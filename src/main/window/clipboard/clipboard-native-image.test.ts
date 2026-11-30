import { describe, expect, it, vi } from 'vitest'
import { capturedClipboardImagePng } from './clipboard-native-image'

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: () => {
      throw new Error('reached the native decoder')
    }
  }
}))

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

describe('capturedClipboardImagePng', () => {
  it.each([
    ['non-binary input', 'iVBORw0KGgo=', 'Clipboard image must be binary data'],
    ['an oversized payload', new Uint8Array(18 * 1024 * 1024 + 1), 'Clipboard image is too large'],
    [
      'a type the decoder cannot read',
      new TextEncoder().encode('GIF89a\x01\x00\x01\x00'),
      'Clipboard image could not be decoded'
    ],
    [
      'a truncated PNG header',
      pngHeader(1, 1).subarray(0, 16),
      'Clipboard image could not be decoded'
    ],
    ['a PNG over the pixel cap', pngHeader(10_000, 10_000), 'Clipboard image is too large']
  ])('rejects %s before decoding', async (_name, input, message) => {
    await expect(capturedClipboardImagePng(input)).rejects.toThrow(message)
  })
})
