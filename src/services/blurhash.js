const sharp = require('sharp');
const { encode } = require('blurhash');
const Product = require('../models/Product');

// A blurhash is a ~30-character string the apps draw as a soft colour blur
// while the real product image downloads (instant on a first install, since
// it arrives with the product list).

const CLOUDINARY = /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//;

/** Tiny Cloudinary rendition of [url] — only Cloudinary images are fetched,
 *  so an admin-typed URL can't make the server request arbitrary hosts. */
function tinyUrl(url) {
  if (!CLOUDINARY.test(url || '')) return null;
  return url.replace('/image/upload/', '/image/upload/w_64,h_64,c_limit,f_png/');
}

async function computeBlurhash(url) {
  const tiny = tinyUrl(url);
  if (!tiny) return '';
  const res = await fetch(tiny, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`image ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 2_000_000) throw new Error('image too large');
  const { data, info } = await sharp(buf)
    .resize(32, 32, { fit: 'inside' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return encode(new Uint8ClampedArray(data), info.width, info.height, 4, 3);
}

/** Recomputes the product's blurhash if its main image changed. Never throws. */
async function refreshBlurhash(product) {
  try {
    if (!product || (product.blurhashFor || '') === (product.imageUrl || '')) return;
    const hash = product.imageUrl ? await computeBlurhash(product.imageUrl) : '';
    await Product.updateOne(
      { _id: product._id, imageUrl: product.imageUrl }, // skip if the image changed again meanwhile
      { blurhash: hash, blurhashFor: product.imageUrl || '' },
    );
  } catch (err) {
    console.error(`Blurhash failed for product ${product?._id}:`, err.message);
  }
}

/** Startup: fill in hashes for products that have none or an outdated one. */
async function backfillBlurhashes() {
  const stale = await Product.find({
    $expr: { $ne: [{ $ifNull: ['$blurhashFor', ''] }, { $ifNull: ['$imageUrl', ''] }] },
  }).select('_id imageUrl blurhashFor');
  for (const p of stale) await refreshBlurhash(p); // one at a time: gentle on memory
  if (stale.length) console.log(`✅ Blurhash: updated ${stale.length} product(s)`);
}

module.exports = { computeBlurhash, refreshBlurhash, backfillBlurhashes };
