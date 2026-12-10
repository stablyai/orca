import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../persistence/loading-store/store'
import { RASTER_IMAGE_PREVIEW_TOO_LARGE_ERROR } from '../../shared/file-preview/raster-image-preview-limits'
import { mintPreviewUrl, type PreviewSender } from './preview-grant-registry'
import { readPreviewGrantRange } from './preview-grant-range-read'

/** Minimal PNG header with valid signature and IHDR width/height for header-limit checks. */
function makePngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 2
  return buf
}

function makeSender(id: number): PreviewSender & EventEmitter {
  return Object.assign(new EventEmitter(), { id })
}

describe('readPreviewGrantRange security boundaries', () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('serves minted image grants only to the owning sender, refuses video grants, and rechecks raster headers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-preview-range-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const store = new Store({ dataFile: join(dir, 'orca-data.json'), serializedState: '{}' })

    const pngPath = join(dir, 'sample.png')
    const pngBytes = makePngHeader(800, 600)
    await writeFile(pngPath, pngBytes)

    const videoPath = join(dir, 'clip.mp4')
    await writeFile(videoPath, Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]))

    const owner = makeSender(9001)
    const other = makeSender(9002)
    cleanups.push(() => {
      owner.emit('destroyed')
      other.emit('destroyed')
    })

    const imageGrant = mintPreviewUrl(
      owner,
      { filePath: pngPath, access: { kind: 'user-file' } },
      store,
      { kind: 'image', mimeType: 'image/png' },
      undefined,
      pngBytes.length
    )
    const videoGrant = mintPreviewUrl(
      owner,
      { filePath: videoPath, access: { kind: 'user-file' } },
      store,
      { kind: 'video', mimeType: 'video/mp4' },
      undefined,
      8
    )

    // Owning sender reads exact byte range and EOF.
    const head = await readPreviewGrantRange(owner, imageGrant.mediaUrl, 0, 16)
    const tail = await readPreviewGrantRange(owner, imageGrant.mediaUrl, 16, 64)
    const eof = await readPreviewGrantRange(owner, imageGrant.mediaUrl, pngBytes.length, 64)
    expect(Buffer.concat([Buffer.from(head), Buffer.from(tail)])).toEqual(pngBytes)
    expect(eof.byteLength).toBe(0)

    // Foreign sender cannot read another window's grant.
    await expect(readPreviewGrantRange(other, imageGrant.mediaUrl, 0, 16)).rejects.toThrow(
      'Preview is no longer available'
    )

    // Non-document (video) grants remain unreadable over IPC.
    await expect(readPreviewGrantRange(owner, videoGrant.mediaUrl, 0, 8)).rejects.toThrow(
      'Preview is no longer available'
    )

    // If the file on disk is swapped with an oversized-dimension raster after mint, reject before decode.
    await writeFile(pngPath, makePngHeader(50_000, 50_000))
    await expect(readPreviewGrantRange(owner, imageGrant.mediaUrl, 0, 33)).rejects.toThrow(
      RASTER_IMAGE_PREVIEW_TOO_LARGE_ERROR
    )
  })
})
