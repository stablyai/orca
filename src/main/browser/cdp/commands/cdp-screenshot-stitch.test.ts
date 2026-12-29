import { crc32, deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { decodePngRgba, encodePngRgba } from './cdp-png-codec'
import { stitchPngTiles } from './cdp-screenshot-stitch'

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i)
  }
  chunk.set(data, 8)
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)) >>> 0, false)
  return chunk
}

function buildPng(
  width: number,
  height: number,
  colorType: number,
  filterType: number,
  pixels: Uint8Array,
  extra?: { palette?: Uint8Array; trns?: Uint8Array }
): Uint8Array {
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1
  const stride = width * bpp
  const filtered = new Uint8Array((stride + 1) * height)
  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c
    const pa = Math.abs(p - a)
    const pb = Math.abs(p - b)
    const pc = Math.abs(p - c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < height; y++) {
    const src = y * stride
    const prev = (y - 1) * stride
    const dst = y * (stride + 1)
    filtered[dst] = filterType
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? pixels[src + i - bpp] : 0
      const up = y > 0 ? pixels[prev + i] : 0
      const pred =
        filterType === 1
          ? left
          : filterType === 2
            ? up
            : filterType === 3
              ? (left + up) >>> 1
              : filterType === 4
                ? paeth(left, up, y > 0 && i >= bpp ? pixels[prev + i - bpp] : 0)
                : 0
      filtered[dst + 1 + i] = (pixels[src + i] - pred) & 0xff
    }
  }
  const ihdr = new Uint8Array(13)
  new DataView(ihdr.buffer).setUint32(0, width, false)
  new DataView(ihdr.buffer).setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = colorType
  const parts = [
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    ...(extra?.palette ? [makeChunk('PLTE', extra.palette)] : []),
    ...(extra?.trns ? [makeChunk('tRNS', extra.trns)] : []),
    makeChunk('IDAT', deflateSync(filtered)),
    makeChunk('IEND', new Uint8Array(0))
  ]
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0))
  let pos = 0
  for (const part of parts) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

function solidTile(w: number, h: number, r: number, g: number, b: number): Uint8Array {
  const rgba = new Uint8Array(w * h * 4)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r
    rgba[i + 1] = g
    rgba[i + 2] = b
    rgba[i + 3] = 255
  }
  return encodePngRgba(w, h, rgba)
}

describe('cdp-screenshot-stitch PNG codec and tile stitching', () => {
  it.each([0, 1, 2, 3, 4])('round-trips RGBA and decodes filter %i accurately', (filterType) => {
    const rgba = Uint8Array.from({ length: 8 * 6 * 4 }, (_, i) => (i * 37 + 13) & 0xff)
    expect(Array.from(decodePngRgba(encodePngRgba(8, 6, rgba)).rgba)).toEqual(Array.from(rgba))
    expect(Array.from(decodePngRgba(buildPng(8, 6, 6, filterType, rgba)).rgba)).toEqual(
      Array.from(rgba)
    )
  })

  it('decodes RGB, grayscale, grayscale+alpha, and indexed+tRNS PNGs to RGBA', () => {
    expect(
      Array.from(decodePngRgba(buildPng(2, 1, 2, 0, new Uint8Array([10, 20, 30, 40, 50, 60]))).rgba)
    ).toEqual([10, 20, 30, 255, 40, 50, 60, 255])
    expect(Array.from(decodePngRgba(buildPng(2, 1, 0, 0, new Uint8Array([42, 200]))).rgba)).toEqual(
      [42, 42, 42, 255, 200, 200, 200, 255]
    )
    expect(Array.from(decodePngRgba(buildPng(1, 1, 4, 0, new Uint8Array([90, 128]))).rgba)).toEqual(
      [90, 90, 90, 128]
    )
    expect(
      Array.from(
        decodePngRgba(
          buildPng(2, 1, 3, 0, new Uint8Array([0, 1]), {
            palette: new Uint8Array([255, 0, 10, 0, 128, 255]),
            trns: new Uint8Array([64])
          })
        ).rgba
      )
    ).toEqual([255, 0, 10, 64, 0, 128, 255, 255])
  })

  it('stitches a 2x2 grid with overlap cropping, 1px-short edge repeat, and BGRA output', () => {
    const plan = {
      columns: [
        { offset: 0, size: 4 },
        { offset: 4, size: 3 }
      ],
      rows: [
        { offset: 0, size: 4 },
        { offset: 4, size: 3 }
      ]
    }
    const tiles = [
      [solidTile(5, 5, 200, 10, 20), solidTile(3, 4, 10, 200, 30)],
      [solidTile(4, 3, 20, 30, 200), solidTile(2, 2, 240, 220, 40)]
    ]
    const decoded = decodePngRgba(stitchPngTiles(plan, tiles, 'png').bytes)
    const at = (x: number, y: number) =>
      Array.from(decoded.rgba.subarray((y * 7 + x) * 4, (y * 7 + x) * 4 + 4))
    expect(at(0, 0)).toEqual([200, 10, 20, 255])
    expect(at(4, 0)).toEqual([10, 200, 30, 255])
    expect(at(0, 4)).toEqual([20, 30, 200, 255])
    expect(at(6, 6)).toEqual([240, 220, 40, 255])

    const bgra = stitchPngTiles(plan, tiles, 'bgra')
    expect(Array.from(bgra.bytes.subarray(0, 4))).toEqual([20, 10, 200, 255])
  })

  it('rejects malformed PNGs and out-of-bounds stitch spans', () => {
    expect(() => decodePngRgba(new Uint8Array(10))).toThrow()
    expect(() => decodePngRgba(new Uint8Array(64))).toThrow(/signature/i)
    expect(() =>
      stitchPngTiles(
        { columns: [{ offset: 2, size: 2 }], rows: [{ offset: 0, size: 2 }] },
        [[solidTile(2, 2, 1, 2, 3)]],
        'png'
      )
    ).toThrow(/invalid tile column span/i)
  })
})
