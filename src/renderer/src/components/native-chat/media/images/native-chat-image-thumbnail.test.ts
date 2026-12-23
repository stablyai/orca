import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  acquireNativeChatImageThumbnail,
  containThumbnailDisplayStyle
} from './native-chat-image-thumbnail'
import { resolveNativeChatImageLoadDimensions } from './use-native-chat-markdown-image-source'
import {
  computeCompactThumbnailCacheKey,
  computeThumbnailDrawPlan,
  isConfirmedStaticBmp,
  isConfirmedStaticJpeg,
  isConfirmedStaticPng,
  isConfirmedStaticRasterBlob,
  isConfirmedStaticWebp,
  resolveNativeChatTileGeometry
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

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('native chat thumbnail static-format verification, geometry, and real acquisition', () => {
  it('positively proves static JPEG, BMP, WebP, and PNG magic bytes and fails closed on mismatches', async () => {
    const animatedWebp = new Uint8Array([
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
    const staticVp8x = new Uint8Array(animatedWebp)
    staticVp8x[20] = 0x10
    const staticVp8 = new Uint8Array([
      ...asciiBytes('RIFF'),
      0,
      0,
      0,
      0,
      ...asciiBytes('WEBP'),
      ...asciiBytes('VP8 ')
    ])

    expect(isConfirmedStaticWebp(animatedWebp)).toBe(false)
    expect(isConfirmedStaticWebp(staticVp8x)).toBe(true)
    expect(isConfirmedStaticWebp(staticVp8)).toBe(true)
    expect(isConfirmedStaticJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true)
    expect(isConfirmedStaticJpeg(new Uint8Array(asciiBytes('GIF89a')))).toBe(false)
    expect(isConfirmedStaticBmp(new Uint8Array([0x42, 0x4d, 0, 0]))).toBe(true)
    expect(isConfirmedStaticBmp(new Uint8Array(asciiBytes('GIF89a')))).toBe(false)

    // Mislabeled animated GIF carrying image/jpeg or image/bmp MIME must be rejected.
    expect(
      await isConfirmedStaticRasterBlob(
        new Blob([new Uint8Array(asciiBytes('GIF89a'))], { type: 'image/jpeg' })
      )
    ).toBe(false)
    expect(
      await isConfirmedStaticRasterBlob(
        new Blob([new Uint8Array(asciiBytes('GIF89a'))], { type: 'image/bmp' })
      )
    ).toBe(false)

    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    const apng = new Uint8Array([
      ...sig,
      ...pngChunk('IHDR', 13),
      ...pngChunk('acTL', 8),
      ...pngChunk('IDAT', 4)
    ])
    const staticPng = new Uint8Array([...sig, ...pngChunk('IHDR', 13), ...pngChunk('IDAT', 4)])
    const truncatedBeforeIdat = new Uint8Array([
      ...sig,
      ...pngChunk('IHDR', 13),
      ...pngChunk('iCCP', 32)
    ])

    expect(isConfirmedStaticPng(apng)).toBe(false)
    expect(isConfirmedStaticPng(staticPng)).toBe(true)
    expect(isConfirmedStaticPng(truncatedBeforeIdat)).toBe(false)
  })

  it('preserves exact cover aspect ratio on non-square tiles and produces compact SHA-256 keys', async () => {
    vi.stubGlobal('window', { devicePixelRatio: 1 })
    const nonSquare = resolveNativeChatTileGeometry(
      'aspect-[4/3] w-full',
      'size-full object-cover',
      {
        width: 160,
        height: 120
      }
    )
    expect(nonSquare).toEqual({ targetWidth: 192, targetHeight: 144, crop: 'cover-center' })
    expect(computeThumbnailDrawPlan(1600, 1200, nonSquare)).toEqual({
      sx: 0,
      sy: 0,
      sw: 1600,
      sh: 1200,
      dw: 192,
      dh: 144
    })

    const coverCenter = computeThumbnailDrawPlan(3840, 1080, {
      targetWidth: 256,
      targetHeight: 256,
      crop: 'cover-center'
    })
    expect(coverCenter).toEqual({ sx: 1380, sy: 0, sw: 1080, sh: 1080, dw: 256, dh: 256 })

    // Tall screenshot matching one target edge still crops without upscaling; exact-aspect small image skips.
    expect(
      computeThumbnailDrawPlan(256, 16_384, {
        targetWidth: 256,
        targetHeight: 256,
        crop: 'cover-center'
      })
    ).toEqual({ sx: 0, sy: 8064, sw: 256, sh: 256, dw: 256, dh: 256 })
    expect(
      computeThumbnailDrawPlan(100, 100, {
        targetWidth: 256,
        targetHeight: 256,
        crop: 'cover-center'
      })
    ).toBeNull()

    const hugeDataUrl = `data:image/png;base64,${'A'.repeat(100_000)}`
    const key = await computeCompactThumbnailCacheKey(hugeDataUrl, nonSquare)
    expect(key).not.toBeNull()
    expect(key!.length).toBeLessThan(128)
  })

  it('actually fetches, decodes, closes bitmap before encode, and returns a live thumbnail blob URL', async () => {
    // Valid JPEG SOI + SOF0 segment declaring 3840x2160 within shared raster preview limits.
    const jpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x08, 0x70, 0x0f, 0x00, 0x01, 0x01, 0x11, 0x00
    ])
    const close = vi.fn()
    let closedBeforeConvert = false
    const drawImage = vi.fn()
    const convertToBlob = vi.fn(async () => {
      closedBeforeConvert = close.mock.calls.length === 1
      return new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/webp' })
    })
    const fetchMock = vi.fn(async () => new Response(new Blob([jpegBytes], { type: 'image/jpeg' })))
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:thumb-created')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.stubGlobal('fetch', fetchMock)
    const createBitmapMock = vi.fn(async () => ({ width: 3840, height: 2160, close }))
    vi.stubGlobal('createImageBitmap', createBitmapMock)
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return { imageSmoothingEnabled: false, imageSmoothingQuality: 'low', drawImage }
        }
        convertToBlob = convertToBlob
      }
    )

    const request = acquireNativeChatImageThumbnail('blob:real-4k-photo', {
      targetWidth: 256,
      targetHeight: 256,
      crop: 'cover-center'
    })
    const handle = await request.promise
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(drawImage).toHaveBeenCalledTimes(1)
    expect(closedBeforeConvert).toBe(true)
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(handle.url).toBe('blob:thumb-created')
    expect(handle.blocked).toBe(false)
    expect(handle.sourceSize).toEqual({ width: 3840, height: 2160 })
    handle.release()
    expect(revokeObjectURL).not.toHaveBeenCalled()

    const cachedHandle = await acquireNativeChatImageThumbnail('blob:real-4k-photo', {
      targetWidth: 256,
      targetHeight: 256,
      crop: 'cover-center'
    }).promise
    expect(cachedHandle.url).toBe('blob:thumb-created')
    expect(cachedHandle.sourceSize).toEqual({ width: 3840, height: 2160 })
    cachedHandle.release()

    // An 8192x8192 PNG exceeds MAX_RASTER_IMAGE_PREVIEW_PIXELS and must return blocked before createImageBitmap.
    const hugePng = new Uint8Array([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      0,
      0,
      0,
      13,
      ...asciiBytes('IHDR'),
      0,
      0,
      0x20,
      0,
      0,
      0,
      0x20,
      0,
      8,
      2,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      ...pngChunk('IDAT', 4)
    ])
    fetchMock.mockResolvedValueOnce(new Response(new Blob([hugePng], { type: 'image/png' })))
    const blockedReq = acquireNativeChatImageThumbnail('blob:huge-8192-png', {
      targetWidth: 256,
      targetHeight: 256,
      crop: 'cover-center'
    })
    const blockedHandle = await blockedReq.promise
    expect(blockedHandle.blocked).toBe(true)
    expect(blockedHandle.url).toBeNull()
    expect(blockedHandle.sourceSize).toBeUndefined()
    expect(createBitmapMock).toHaveBeenCalledTimes(1)
    blockedHandle.release()
  })

  it('preserves original display dimensions for contain thumbnails independent of DPR', () => {
    expect(containThumbnailDisplayStyle({ width: 3840, height: 960 }, 96)).toEqual({
      width: 'min(3840px, calc(var(--spacing, 0.25rem) * 384))',
      height: 'auto',
      aspectRatio: '3840 / 960'
    })
    expect(containThumbnailDisplayStyle({ width: 1000, height: 2000 }, 96)).toEqual({
      width: 'min(1000px, calc(var(--spacing, 0.25rem) * 48))',
      height: 'auto',
      aspectRatio: '1000 / 2000'
    })
    expect(containThumbnailDisplayStyle(undefined, 96)).toBeUndefined()
    expect(containThumbnailDisplayStyle({ width: 0, height: 200 }, 96)).toBeUndefined()
    expect(containThumbnailDisplayStyle({ width: 200, height: -1 }, 96)).toBeUndefined()
  })

  it('requires safe dimensions before falling back to an inline original without Web Crypto or bitmap support', async () => {
    vi.stubGlobal('Worker', undefined)
    vi.stubGlobal('crypto', undefined)
    vi.stubGlobal('createImageBitmap', undefined)
    const geometry = { targetWidth: 256, targetHeight: 256, crop: 'contain' as const }
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ', 'base64')
    const check = async (mime: string): Promise<boolean> => {
      const src = `data:image/${mime};base64,${png.toString('base64')}`
      const handle = await acquireNativeChatImageThumbnail(src, geometry).promise
      handle.release()
      return handle.blocked
    }
    expect(await check('apng')).toBe(false)
    png.writeUInt32BE(8192, 16)
    png.writeUInt32BE(8192, 20)
    expect(await check('png')).toBe(true)
    expect(await check('apng')).toBe(true)
    png.writeUInt32BE(0, 16)
    expect(await check('png')).toBe(true)
  })

  it('drops abandoned queued thumbnail requests immediately when canceled while decode slots are busy', async () => {
    const pendingFetches: (() => void)[] = []
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          pendingFetches.push(() => resolve(new Response(null, { status: 404 })))
        })
    )
    vi.stubGlobal('fetch', fetchMock)
    const geometry = { targetWidth: 256, targetHeight: 256, crop: 'cover-center' as const }

    const busy1 = acquireNativeChatImageThumbnail('blob:busy-1', geometry)
    const busy2 = acquireNativeChatImageThumbnail('blob:busy-2', geometry)
    const queued = acquireNativeChatImageThumbnail('blob:queued-abandoned', geometry)
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    queued.cancelWait()
    const queuedResult = await queued.promise
    expect(queuedResult.url).toBeNull()

    for (const finish of pendingFetches) {
      finish()
    }
    await Promise.all([busy1.promise, busy2.promise])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent data URL key digests and skips hashing when canceled before encoding', async () => {
    // Exercise the non-worker digest fallback deterministically so crypto.subtle.digest is directly observable.
    vi.stubGlobal('Worker', undefined)
    const digestSpy = vi.spyOn(crypto.subtle, 'digest')
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)
    const geometry = { targetWidth: 256, targetHeight: 256, crop: 'cover-center' as const }

    const canceled = acquireNativeChatImageThumbnail('data:image/png;base64,AAAA_CANCEL', geometry)
    canceled.cancelWait()
    expect((await canceled.promise).url).toBeNull()
    expect(digestSpy).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()

    const sharedSrc = 'data:image/png;base64,BBBB_SHARED_INLINE'
    const shared = Array.from({ length: 4 }, () =>
      acquireNativeChatImageThumbnail(sharedSrc, geometry)
    )
    await Promise.all(shared.map((r) => r.promise))
    expect(digestSpy).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Contain geometry is independent of measured box size so auto-sized images never oscillate.
    const small = resolveNativeChatTileGeometry('max-h-[218px] w-fit', 'object-contain', {
      width: 80,
      height: 80
    })
    const large = resolveNativeChatTileGeometry('max-h-[218px] w-fit', 'object-contain', {
      width: 657,
      height: 220
    })
    expect(small).toEqual(large)
  })

  it('reuses a released contain thumbnail on the second scroll pass without re-fetching or re-decoding', async () => {
    const jpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x08, 0x70, 0x0f, 0x00, 0x01, 0x01, 0x11, 0x00
    ])
    const close = vi.fn()
    const drawImage = vi.fn()
    const convertToBlob = vi.fn(
      async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' })
    )
    const fetchMock = vi.fn(async () => new Response(new Blob([jpegBytes], { type: 'image/jpeg' })))
    const createObjectURL = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:contain-scroll-thumb')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.stubGlobal('fetch', fetchMock)
    const createBitmapMock = vi.fn(async () => ({ width: 3840, height: 2160, close }))
    vi.stubGlobal('createImageBitmap', createBitmapMock)
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return { imageSmoothingEnabled: false, imageSmoothingQuality: 'low', drawImage }
        }
        convertToBlob = convertToBlob
      }
    )

    const geometry = resolveNativeChatTileGeometry('', 'object-contain', null)
    const first = await acquireNativeChatImageThumbnail('blob:markdown-scroll-pass', geometry)
      .promise
    expect(first.url).toBe('blob:contain-scroll-thumb')
    expect(first.blocked).toBe(false)
    first.release()
    expect(revokeObjectURL).not.toHaveBeenCalled()

    const second = await acquireNativeChatImageThumbnail('blob:markdown-scroll-pass', geometry)
      .promise
    expect(second.url).toBe('blob:contain-scroll-thumb')
    expect(second.blocked).toBe(false)
    second.release()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(createBitmapMock).toHaveBeenCalledTimes(1)
    expect(createObjectURL).toHaveBeenCalledTimes(1)
  })

  it('records full-resolution dimensions for downscaled thumbnails without hiding dimensionless loads', () => {
    expect(
      resolveNativeChatImageLoadDimensions(768, 512, true, { width: 2400, height: 1600 })
    ).toEqual({ w: 2400, h: 1600 })
    expect(
      resolveNativeChatImageLoadDimensions(2400, 1600, false, { width: 1200, height: 800 })
    ).toEqual({ w: 2400, h: 1600 })
    expect(resolveNativeChatImageLoadDimensions(0, 0, true, { width: 2400, height: 1600 })).toEqual(
      { w: 0, h: 0 }
    )
  })
})
