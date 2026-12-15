import { describe, expect, it } from 'vitest'
import { isAnimatedPng, isAnimatedWebp } from './native-chat-image-thumbnail'

function asciiBytes(text: string): number[] {
  return [...text].map((ch) => ch.charCodeAt(0))
}

function pngChunk(type: string, dataLength: number): number[] {
  return [
    (dataLength >>> 24) & 0xff,
    (dataLength >>> 16) & 0xff,
    (dataLength >>> 8) & 0xff,
    dataLength & 0xff,
    ...asciiBytes(type),
    ...Array.from({ length: dataLength + 4 }, () => 0)
  ]
}

describe('native chat thumbnail animated-image detection', () => {
  it('detects animated WebP via VP8X animation flag and ignores static WebP', () => {
    const animated = new Uint8Array([
      ...asciiBytes('RIFF'),
      0,
      0,
      0,
      0,
      ...asciiBytes('WEBP'),
      ...asciiBytes('VP8X'),
      10,
      0,
      0,
      0,
      0x02
    ])
    const staticVp8x = new Uint8Array(animated)
    staticVp8x[20] = 0x10 // alpha bit only

    expect(isAnimatedWebp(animated)).toBe(true)
    expect(isAnimatedWebp(staticVp8x)).toBe(false)
    expect(
      isAnimatedWebp(
        new Uint8Array([
          ...asciiBytes('RIFF'),
          0,
          0,
          0,
          0,
          ...asciiBytes('WEBP'),
          ...asciiBytes('VP8 ')
        ])
      )
    ).toBe(false)
  })

  it('detects APNG via acTL chunk before IDAT and ignores static PNG', () => {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    const apng = new Uint8Array([
      ...sig,
      ...pngChunk('IHDR', 13),
      ...pngChunk('acTL', 8),
      ...pngChunk('IDAT', 4)
    ])
    const staticPng = new Uint8Array([...sig, ...pngChunk('IHDR', 13), ...pngChunk('IDAT', 4)])

    expect(isAnimatedPng(apng)).toBe(true)
    expect(isAnimatedPng(staticPng)).toBe(false)
    expect(isAnimatedPng(new Uint8Array([1, 2, 3, 4]))).toBe(false)
  })
})
