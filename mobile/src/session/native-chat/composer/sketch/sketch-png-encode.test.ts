import { unzlibSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { encodeSketchPng } from './sketch-png-encode'

function readChunk(
  png: Uint8Array,
  offset: number
): { type: string; data: Uint8Array; next: number } {
  const length = new DataView(png.buffer, png.byteOffset).getUint32(offset)
  return {
    type: String.fromCharCode(...png.subarray(offset + 4, offset + 8)),
    data: png.subarray(offset + 8, offset + 8 + length),
    next: offset + 12 + length
  }
}

describe('encodeSketchPng', () => {
  it('writes a PNG whose pixels are the stroke on the background', () => {
    const png = encodeSketchPng(
      [{ color: [50, 118, 242], width: 4, points: [2, 5, 18, 5] }],
      { width: 20, height: 10 },
      [21, 21, 21]
    )

    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const header = readChunk(png, 8)
    const pixels = readChunk(png, header.next)
    const end = readChunk(png, pixels.next)
    expect([header.type, pixels.type, end.type]).toEqual(['IHDR', 'IDAT', 'IEND'])
    expect(end.next).toBe(png.length)
    // 20 x 10 points at the 2x export scale, 8-bit RGB.
    expect([...header.data]).toEqual([0, 0, 0, 40, 0, 0, 0, 20, 8, 2, 0, 0, 0])

    const rows = unzlibSync(pixels.data)
    const stride = 40 * 3 + 1
    expect(rows.length).toBe(stride * 20)
    const pixel = (x: number, y: number): number[] => [
      ...rows.subarray(y * stride + 1 + x * 3, y * stride + 4 + x * 3)
    ]
    expect(pixel(20, 10)).toEqual([50, 118, 242])
    expect(pixel(20, 1)).toEqual([21, 21, 21])
    expect(pixel(39, 19)).toEqual([21, 21, 21])
  })
})
