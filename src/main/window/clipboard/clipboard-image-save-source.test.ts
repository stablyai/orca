import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR
} from '../../../shared/clipboard/clipboard-image'
import { pasteEventImagePng } from './clipboard-image-save-source'

const decoded = vi.hoisted(() => ({
  createFromBuffer: vi.fn((buffer: Buffer) => ({
    isEmpty: () => buffer.byteLength === 0 || buffer[0] === 0,
    getSize: () => ({ width: 4, height: 3 }),
    toPNG: () => Buffer.from('png-of-event-image'),
    resize: () => ({ toPNG: () => Buffer.from('resized') })
  }))
}))

vi.mock('electron', () => ({ nativeImage: { createFromBuffer: decoded.createFromBuffer } }))

afterEach(() => {
  decoded.createFromBuffer.mockClear()
})

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set([73, 72, 68, 82], 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

describe('pasteEventImagePng', () => {
  it('encodes the paste event bytes as the saved PNG', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4])
    const png = await pasteEventImagePng(bytes)
    expect(png?.toString()).toBe('png-of-event-image')
    expect([...decoded.createFromBuffer.mock.calls[0][0]]).toEqual([1, 2, 3, 4])
  })

  it('returns null when nothing usable was sent or the bytes are no image', async () => {
    await expect(pasteEventImagePng(undefined)).resolves.toBeNull()
    await expect(pasteEventImagePng('not bytes')).resolves.toBeNull()
    await expect(pasteEventImagePng(new Uint8Array())).resolves.toBeNull()
    expect(decoded.createFromBuffer).not.toHaveBeenCalled()
    await expect(pasteEventImagePng(new Uint8Array([0, 1]))).resolves.toBeNull()
  })

  it('refuses an oversized image before decoding it', async () => {
    await expect(
      pasteEventImagePng(new Uint8Array(CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1))
    ).rejects.toThrow(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
    await expect(pasteEventImagePng(pngHeader(100_000, 100_000))).rejects.toThrow(
      CLIPBOARD_IMAGE_TOO_LARGE_ERROR
    )
    expect(decoded.createFromBuffer).not.toHaveBeenCalled()
  })
})
