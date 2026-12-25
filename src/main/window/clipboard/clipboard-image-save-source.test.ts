import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR
} from '../../../shared/clipboard/clipboard-image'
import { pasteEventImagePng } from './clipboard-image-save-source'
import { saveRequestedClipboardImage } from './clipboard-image-save-request'

const decoded = vi.hoisted(() => ({
  createFromBuffer: vi.fn((buffer: Buffer) => ({
    isEmpty: () => buffer.byteLength === 0 || buffer[0] === 0,
    getSize: () => ({ width: 4, height: 3 }),
    toPNG: () => Buffer.from(buffer[0] === 2 ? 'png-of-clipboard' : 'png-of-event-image'),
    resize: () => ({ toPNG: () => Buffer.from('resized') })
  }))
}))

const nativeClipboard = vi.hoisted(() => ({
  read: vi.fn(async () => [
    { types: ['image/png'], getType: async () => new Blob([new Uint8Array([2])]) }
  ])
}))

vi.mock('electron', () => ({
  clipboard: nativeClipboard,
  nativeImage: { createFromBuffer: decoded.createFromBuffer }
}))

afterEach(() => {
  decoded.createFromBuffer.mockClear()
  nativeClipboard.read.mockClear()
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

describe('saveRequestedClipboardImage', () => {
  const save = async (png: Buffer): Promise<string> => `/saved/${png.toString()}`

  it('saves the paste event image instead of a later clipboard read', async () => {
    await expect(
      saveRequestedClipboardImage({ eventImageBytes: new Uint8Array([1]) }, save)
    ).resolves.toBe('/saved/png-of-event-image')
    expect(nativeClipboard.read).not.toHaveBeenCalled()
  })

  it('reads the native clipboard when the paste event bytes hold no image', async () => {
    for (const eventImageBytes of [new Uint8Array(), new Uint8Array([0, 1])]) {
      await expect(saveRequestedClipboardImage({ eventImageBytes }, save)).resolves.toBe(
        '/saved/png-of-clipboard'
      )
    }
  })

  it('never reads the native clipboard when noClipboardFallback is true', async () => {
    await expect(
      saveRequestedClipboardImage(
        { eventImageBytes: new Uint8Array([0, 1]), noClipboardFallback: true },
        save
      )
    ).resolves.toBeNull()
    expect(nativeClipboard.read).not.toHaveBeenCalled()
  })
})
