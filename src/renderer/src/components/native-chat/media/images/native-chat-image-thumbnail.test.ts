import { describe, expect, it } from 'vitest'
import {
  compactThumbnailCacheKey,
  computeThumbnailDrawPlan,
  isConfirmedStaticPng,
  isConfirmedStaticWebp
} from './native-chat-image-thumbnail-codec'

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

describe('native chat thumbnail static-format verification and cover geometry', () => {
  it('positively proves static WebP and fails closed on animated or truncated headers', () => {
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
    const staticVp8 = new Uint8Array([
      ...asciiBytes('RIFF'),
      0,
      0,
      0,
      0,
      ...asciiBytes('WEBP'),
      ...asciiBytes('VP8 ')
    ])

    expect(isConfirmedStaticWebp(animated)).toBe(false)
    expect(isConfirmedStaticWebp(staticVp8x)).toBe(true)
    expect(isConfirmedStaticWebp(staticVp8)).toBe(true)
    expect(isConfirmedStaticWebp(new Uint8Array([1, 2, 3]))).toBe(false)
  })

  it('requires IDAT before acTL to confirm static PNG and fails closed on truncated ancillary chunks', () => {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    const apng = new Uint8Array([
      ...sig,
      ...pngChunk('IHDR', 13),
      ...pngChunk('acTL', 8),
      ...pngChunk('IDAT', 4)
    ])
    const staticPng = new Uint8Array([...sig, ...pngChunk('IHDR', 13), ...pngChunk('IDAT', 4)])
    // Large ancillary chunk exceeding header slice with no IDAT observed must fail closed.
    const truncatedBeforeIdat = new Uint8Array([
      ...sig,
      ...pngChunk('IHDR', 13),
      ...pngChunk('iCCP', 32)
    ])

    expect(isConfirmedStaticPng(apng)).toBe(false)
    expect(isConfirmedStaticPng(staticPng)).toBe(true)
    expect(isConfirmedStaticPng(truncatedBeforeIdat)).toBe(false)
  })

  it('crops cover tiles to the rendered aspect before resizing and avoids upscaling small images', () => {
    const coverCenter = computeThumbnailDrawPlan(3840, 1080, {
      targetWidth: 256,
      targetHeight: 256,
      crop: 'cover-center'
    })
    expect(coverCenter).toEqual({ sx: 1380, sy: 0, sw: 1080, sh: 1080, dw: 256, dh: 256 })

    const coverTopLeft = computeThumbnailDrawPlan(3840, 1080, {
      targetWidth: 256,
      targetHeight: 256,
      crop: 'cover-top-left'
    })
    expect(coverTopLeft).toEqual({ sx: 0, sy: 0, sw: 1080, sh: 1080, dw: 256, dh: 256 })

    // Source shorter than physical target must not be cropped/upscaled.
    expect(
      computeThumbnailDrawPlan(1200, 200, {
        targetWidth: 256,
        targetHeight: 256,
        crop: 'cover-center'
      })
    ).toBeNull()

    const hugeDataUrl = `data:image/png;base64,${'A'.repeat(100_000)}`
    const key = compactThumbnailCacheKey(hugeDataUrl, {
      targetWidth: 256,
      targetHeight: 256,
      crop: 'cover-center'
    })
    expect(key.length).toBeLessThan(128)
  })
})
