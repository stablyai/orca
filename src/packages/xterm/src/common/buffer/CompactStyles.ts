/**
 * Orca: shared styles of packed scrollback rows. Rows must never write to them.
 * @license MIT
 */

// Repeated log formats share immutable style arrays. Bound the cache independently of the session count.
let $indices = new Uint8Array(1024);
let $styleHash = 0;
const indexCache: (Uint8Array | undefined)[] = [];
const paletteCache: (Uint32Array | undefined)[] = [];

export function recordStyle(from: number, end: number, index: number): void {
  if (end > $indices.length) {
    const grown = new Uint8Array(end * 2);
    grown.set($indices);
    $indices = grown;
  }
  $styleHash = ((from === 0 ? 0 : $styleHash * 31) + end * 7 + index) | 0;
  $indices.fill(index, from, end);
}

export function compactIndices(cols: number): Uint8Array {
  const slot = ($styleHash ^ ($styleHash >>> 16)) & 255;
  const cached = indexCache[slot];
  if (cached && cached.length === cols) {
    let i = 0;
    while (i < cols && cached[i] === $indices[i]) {
      i++;
    }
    if (i === cols) {
      return cached;
    }
  }
  const indices = $indices.slice(0, cols);
  indexCache[slot] = indices;
  return indices;
}

export function compactPalette(palette: Uint32Array, count: number): Uint32Array {
  const length = count * 2;
  let hash = 0;
  for (let i = 0; i < length; i++) {
    hash = (hash * 31 + palette[i]) | 0;
  }
  const slot = (hash ^ (hash >>> 16)) & 255;
  const cached = paletteCache[slot];
  if (cached && cached.length === length) {
    let i = 0;
    while (i < length && cached[i] === palette[i]) {
      i++;
    }
    if (i === length) {
      return cached;
    }
  }
  const colors = palette.slice(0, length);
  paletteCache[slot] = colors;
  return colors;
}
