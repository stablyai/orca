import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import zlib from 'node:zlib'
import { build as esbuild } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readRasterImageDimensions } from '../../shared/file-preview/raster-image-dimensions'
import {
  isOversizedRasterThumbnailDimensions,
  isRasterImagePreviewDimensions,
  MAX_OVERSIZED_RASTER_THUMBNAIL_PIXELS
} from '../../shared/file-preview/raster-image-preview-limits'
import { buildImageDataUri } from '../../shared/file-preview/image-data-uri'
import { readLocalFileContent } from '../filesystem/local-file-io/filesystem-file-content-inspection'
import { readAttachmentPreview } from '../native-chat/agent-session-attachments/agent-session-attachment-preview-read'
import { probeOversizedStaticPngHeader } from './oversized-png-header'
import { streamDownscaleOversizedPng } from './oversized-png-thumbnail-codec'
import { createOversizedPngThumbnailCache } from './oversized-png-thumbnail-client'
import type { OversizedPngThumbnailWorkerResponse } from './oversized-png-thumbnail-worker-protocol'

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.allocUnsafe(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 4, 'ascii')
  data.copy(out, 8)
  let c = 0xffffffff
  for (let i = 4; i < 8 + data.length; i += 1) {
    c = CRC_TABLE[(c ^ out[i]!) & 0xff]! ^ (c >>> 8)
  }
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + data.length)
  return out
}

/** Builds a valid solid/banded PNG quickly in memory using zlib streaming deflate. */
async function writeTestPng(
  filePath: string,
  options: {
    width: number
    height: number
    colorType?: 2 | 3 | 6
    interlace?: 0 | 1
    animated?: boolean
    filterType?: 0 | 1 | 2
    rgba?: [number, number, number, number]
  }
): Promise<Buffer> {
  const {
    width,
    height,
    colorType = 6,
    interlace = 0,
    animated = false,
    filterType = 1,
    rgba = [40, 120, 220, 255]
  } = options
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = colorType
  ihdr[12] = interlace

  const extraChunks: Buffer[] = []
  if (animated) {
    const actl = Buffer.alloc(8)
    actl.writeUInt32BE(2, 0)
    extraChunks.push(pngChunk('acTL', actl))
  }
  if (colorType === 3) {
    extraChunks.push(pngChunk('PLTE', Buffer.from([rgba[0], rgba[1], rgba[2]])))
    extraChunks.push(pngChunk('tRNS', Buffer.from([rgba[3]])))
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1
  const row = Buffer.alloc(1 + width * bpp)
  row[0] = filterType
  if (filterType === 1) {
    // Sub filter: first pixel carries the color, remaining bytes are 0 deltas.
    if (colorType === 6) {
      row[1] = rgba[0]
      row[2] = rgba[1]
      row[3] = rgba[2]
      row[4] = rgba[3]
    } else if (colorType === 2) {
      row[1] = rgba[0]
      row[2] = rgba[1]
      row[3] = rgba[2]
    }
  } else if (filterType === 0) {
    for (let x = 0; x < width; x += 1) {
      const off = 1 + x * bpp
      if (colorType === 6) {
        row[off] = rgba[0]
        row[off + 1] = rgba[1]
        row[off + 2] = rgba[2]
        row[off + 3] = rgba[3]
      } else if (colorType === 2) {
        row[off] = rgba[0]
        row[off + 1] = rgba[1]
        row[off + 2] = rgba[2]
      }
    }
  }

  const deflater = zlib.createDeflate({ level: 1 })
  const idatParts: Buffer[] = []
  deflater.on('data', (chunk: Buffer) => idatParts.push(chunk))
  const done = new Promise<void>((res, rej) => {
    deflater.once('end', () => res())
    deflater.once('error', rej)
  })
  const zeroRow = Buffer.alloc(1 + width * bpp)
  zeroRow[0] = 2 // Up filter with all-zero deltas repeats row 0
  for (let y = 0; y < height; y += 1) {
    const line = filterType === 2 && y > 0 ? zeroRow : row
    if (!deflater.write(line)) {
      await new Promise<void>((r) => deflater.once('drain', r))
    }
  }
  deflater.end()
  await done
  const bytes = Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    ...extraChunks,
    pngChunk('IDAT', Buffer.concat(idatParts)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
  writeFileSync(filePath, bytes)
  return bytes
}

describe('oversized PNG streaming thumbnails', () => {
  let rootDir: string
  let storeDir: string
  const uploadId = '11111111-1111-4111-8111-111111111111'
  let underLimitPath: string
  let underLimitBytes: Buffer
  let overLimit42MpPath: string
  let overLimit42MpBytes: Buffer
  let overHardCapPath: string
  let overHardCapBytes: Buffer

  beforeAll(async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-oversized-png-test-'))
    storeDir = join(rootDir, 'agent-session-attachments')
    const uploadDir = join(storeDir, uploadId)
    const { mkdirSync } = await import('node:fs')
    mkdirSync(uploadDir, { recursive: true })

    underLimitPath = join(uploadDir, 'normal-1400x4300.png')
    underLimitBytes = await writeTestPng(underLimitPath, {
      width: 1400,
      height: 4300,
      filterType: 2
    })

    overLimit42MpPath = join(uploadDir, 'full-page.png')
    overLimit42MpBytes = await writeTestPng(overLimit42MpPath, {
      width: 2800,
      height: 15118,
      filterType: 1,
      rgba: [32, 144, 210, 255]
    })

    // 20000x15000 = 300 MP (> 200 MiPx hard cap): only header bytes needed because it must never be decoded.
    overHardCapPath = join(uploadDir, 'bomb-300mp.png')
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(20_000, 0)
    ihdr.writeUInt32BE(15_000, 4)
    ihdr[8] = 8
    ihdr[9] = 6
    overHardCapBytes = Buffer.concat([
      PNG_SIG,
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(16))),
      pngChunk('IEND', Buffer.alloc(0))
    ])
    writeFileSync(overHardCapPath, overHardCapBytes)
  }, 30_000)

  afterAll(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('classifies under-limit, over-limit, and over-hard-cap dimensions accurately', () => {
    expect(isRasterImagePreviewDimensions({ width: 1400, height: 4300 })).toBe(true)
    expect(isOversizedRasterThumbnailDimensions({ width: 1400, height: 4300 })).toBe(false)

    expect(isRasterImagePreviewDimensions({ width: 2800, height: 15118 })).toBe(false)
    expect(isOversizedRasterThumbnailDimensions({ width: 2800, height: 15118 })).toBe(true)

    expect(isRasterImagePreviewDimensions({ width: 10_000, height: 15_000 })).toBe(false)
    expect(isOversizedRasterThumbnailDimensions({ width: 10_000, height: 15_000 })).toBe(true)

    expect(20_000 * 15_000).toBeGreaterThan(MAX_OVERSIZED_RASTER_THUMBNAIL_PIXELS)
    expect(isOversizedRasterThumbnailDimensions({ width: 20_000, height: 15_000 })).toBe(false)
    expect(isOversizedRasterThumbnailDimensions({ width: 32_769, height: 2000 })).toBe(false)

    expect(probeOversizedStaticPngHeader(underLimitBytes)).toBeNull()
    expect(probeOversizedStaticPngHeader(overLimit42MpBytes)).toMatchObject({
      width: 2800,
      height: 15118,
      colorType: 6,
      interlace: 0
    })
    expect(probeOversizedStaticPngHeader(overHardCapBytes)).toBeNull()
  })

  it('streams a 42 MP PNG down to a tile-sized static PNG and rejects interlaced/animated/hard-cap PNGs', async () => {
    const shrunk = await streamDownscaleOversizedPng(overLimit42MpPath)
    expect(shrunk).not.toBeNull()
    expect(shrunk!.width).toBe(190)
    expect(shrunk!.height).toBe(1024)
    expect(readRasterImageDimensions(shrunk!.bytes)).toEqual({ width: 190, height: 1024 })
    expect(isRasterImagePreviewDimensions({ width: shrunk!.width, height: shrunk!.height })).toBe(
      true
    )

    // Phone and desktop preview limits both accept the shrunk thumbnail.
    const phoneUri = buildImageDataUri('image/png', Buffer.from(shrunk!.bytes).toString('base64'))
    expect(phoneUri?.startsWith('data:image/png;base64,')).toBe(true)

    // Under-limit and over-hard-cap images are skipped.
    expect(await streamDownscaleOversizedPng(underLimitPath)).toBeNull()
    expect(await streamDownscaleOversizedPng(overHardCapPath)).toBeNull()

    // Interlaced and animated oversized PNGs return null (stay chips).
    const interlacedPath = join(rootDir, 'interlaced.png')
    const ihdrInterlaced = Buffer.alloc(13)
    ihdrInterlaced.writeUInt32BE(2800, 0)
    ihdrInterlaced.writeUInt32BE(15118, 4)
    ihdrInterlaced[8] = 8
    ihdrInterlaced[9] = 6
    ihdrInterlaced[12] = 1
    writeFileSync(
      interlacedPath,
      Buffer.concat([
        PNG_SIG,
        pngChunk('IHDR', ihdrInterlaced),
        pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(16))),
        pngChunk('IEND', Buffer.alloc(0))
      ])
    )
    expect(
      probeOversizedStaticPngHeader(
        await import('node:fs').then((fs) => fs.readFileSync(interlacedPath))
      )
    ).toBeNull()
    expect(await streamDownscaleOversizedPng(interlacedPath)).toBeNull()

    const animatedPath = join(rootDir, 'animated.png')
    const ihdrAnim = Buffer.alloc(13)
    ihdrAnim.writeUInt32BE(2800, 0)
    ihdrAnim.writeUInt32BE(15118, 4)
    ihdrAnim[8] = 8
    ihdrAnim[9] = 6
    writeFileSync(
      animatedPath,
      Buffer.concat([
        PNG_SIG,
        pngChunk('IHDR', ihdrAnim),
        pngChunk('acTL', Buffer.alloc(8)),
        pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(16))),
        pngChunk('IEND', Buffer.alloc(0))
      ])
    )
    expect(await streamDownscaleOversizedPng(animatedPath)).toBeNull()
  })

  it('supports RGB and indexed palette PNGs', async () => {
    const rgbPath = join(rootDir, 'rgb.png')
    await writeTestPng(rgbPath, {
      width: 6000,
      height: 6000,
      colorType: 2,
      filterType: 1,
      rgba: [200, 100, 50, 255]
    })
    const rgb = await streamDownscaleOversizedPng(rgbPath)
    expect(rgb).not.toBeNull()
    expect(readRasterImageDimensions(rgb!.bytes)).toEqual({ width: 1024, height: 1024 })

    const indexedPath = join(rootDir, 'indexed.png')
    await writeTestPng(indexedPath, {
      width: 6000,
      height: 6000,
      colorType: 3,
      filterType: 0,
      rgba: [10, 200, 90, 200]
    })
    const indexed = await streamDownscaleOversizedPng(indexedPath)
    expect(indexed).not.toBeNull()
    expect(readRasterImageDimensions(indexed!.bytes)).toEqual({ width: 1024, height: 1024 })
  })

  it('leaves under-limit unchanged, shrinks over-limit, and keeps over-hard-cap as chip across desktop and phone readers', async () => {
    const cache = createOversizedPngThumbnailCache(async ({ filePath, maxWidth, maxHeight }) => {
      const result = await streamDownscaleOversizedPng(filePath, { maxWidth, maxHeight })
      return result ? Buffer.from(result.bytes) : null
    })
    const spyDownscale = vi.fn(cache.read)

    // 1. Under limit (1400x4300): exact original bytes, downscaler never called.
    const localUnder = await readLocalFileContent(underLimitPath, {
      oversizedPngThumbnail: true,
      downscaleOversizedPng: spyDownscale
    })
    expect(Buffer.from(localUnder.content, 'base64').equals(underLimitBytes)).toBe(true)
    const phoneUnder = await readAttachmentPreview(
      storeDir,
      underLimitPath,
      async () => {},
      3 * 1024 * 1024,
      spyDownscale
    )
    expect(Buffer.from(phoneUnder.content, 'base64').equals(underLimitBytes)).toBe(true)
    expect(spyDownscale).not.toHaveBeenCalled()

    // 2. Over 32 MiPx (2800x15118): shrunk for chat-image desktop + phone, untouched for plain file reads.
    const plainRead = await readLocalFileContent(overLimit42MpPath, {
      downscaleOversizedPng: spyDownscale
    })
    expect(Buffer.from(plainRead.content, 'base64').equals(overLimit42MpBytes)).toBe(true)
    expect(spyDownscale).not.toHaveBeenCalled()

    const localOver = await readLocalFileContent(overLimit42MpPath, {
      oversizedPngThumbnail: true,
      downscaleOversizedPng: spyDownscale
    })
    const localThumb = Buffer.from(localOver.content, 'base64')
    expect(readRasterImageDimensions(localThumb)).toEqual({ width: 190, height: 1024 })

    const phoneOver = await readAttachmentPreview(
      storeDir,
      overLimit42MpPath,
      async () => {},
      3 * 1024 * 1024,
      spyDownscale
    )
    const phoneThumb = Buffer.from(phoneOver.content, 'base64')
    expect(readRasterImageDimensions(phoneThumb)).toEqual({ width: 190, height: 1024 })
    expect(
      buildImageDataUri(phoneOver.mimeType, phoneOver.content)?.startsWith('data:image/png;base64,')
    ).toBe(true)

    // 3. Over hard cap (300 MP): downscaler never called; desktop and phone both reject to chip.
    spyDownscale.mockClear()
    const localBomb = await readLocalFileContent(overHardCapPath, {
      oversizedPngThumbnail: true,
      downscaleOversizedPng: spyDownscale
    })
    expect(spyDownscale).not.toHaveBeenCalled()
    expect(
      isRasterImagePreviewDimensions(
        readRasterImageDimensions(Buffer.from(localBomb.content, 'base64'))
      )
    ).toBe(false)
    expect(buildImageDataUri(localBomb.mimeType, localBomb.content)).toBeNull()

    const phoneBomb = await readAttachmentPreview(
      storeDir,
      overHardCapPath,
      async () => {},
      3 * 1024 * 1024,
      spyDownscale
    )
    expect(spyDownscale).not.toHaveBeenCalled()
    expect(buildImageDataUri(phoneBomb.mimeType, phoneBomb.content)).toBeNull()
  })

  it('caches and deduplicates concurrent decodes on the host', async () => {
    let calls = 0
    const cache = createOversizedPngThumbnailCache(async ({ filePath, maxWidth, maxHeight }) => {
      calls += 1
      const result = await streamDownscaleOversizedPng(filePath, { maxWidth, maxHeight })
      return result ? Buffer.from(result.bytes) : null
    })
    const stats = statSync(overLimit42MpPath)
    const identity = { size: stats.size, mtimeMs: stats.mtimeMs }
    const [first, second] = await Promise.all([
      cache.read(overLimit42MpPath, identity),
      cache.read(overLimit42MpPath, identity)
    ])
    const third = await cache.read(overLimit42MpPath, identity)
    expect(calls).toBe(1)
    expect(first).not.toBeNull()
    expect(second?.equals(first!)).toBe(true)
    expect(third?.equals(first!)).toBe(true)

    // New mtime invalidates cache.
    await cache.read(overLimit42MpPath, { size: stats.size, mtimeMs: stats.mtimeMs + 1 })
    expect(calls).toBe(2)
  })

  it('runs the bundled worker thread end-to-end on a 42 MP PNG', async () => {
    const workerOut = join(rootDir, 'oversized-png-thumbnail-worker-entry.cjs')
    await esbuild({
      entryPoints: [resolve('src/main/media/oversized-png-thumbnail-worker-entry.ts')],
      outfile: workerOut,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node24'
    })
    const worker = new Worker(workerOut, {
      resourceLimits: { maxYoungGenerationSizeMb: 4, maxOldGenerationSizeMb: 32 }
    })
    try {
      const response = await new Promise<OversizedPngThumbnailWorkerResponse>((res, rej) => {
        worker.once('message', res)
        worker.once('error', rej)
        worker.postMessage({
          id: 1,
          filePath: overLimit42MpPath,
          maxWidth: 1024,
          maxHeight: 1024,
          maxFileBytes: 50 * 1024 * 1024
        })
      })
      expect(response.ok).toBe(true)
      if (response.ok) {
        expect(response.result?.width).toBe(190)
        expect(response.result?.height).toBe(1024)
        expect(readRasterImageDimensions(response.result!.bytes)).toEqual({
          width: 190,
          height: 1024
        })
      }
    } finally {
      await worker.terminate()
    }
  })
})
