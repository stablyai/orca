import { describe, expect, it, vi } from 'vitest'
import { capturedClipboardImagePng } from './clipboard-native-image'

const createFromBuffer = vi.hoisted(() =>
  vi.fn((_buffer: Buffer): unknown => {
    throw new Error('reached the native decoder')
  })
)
vi.mock('electron', () => ({ nativeImage: { createFromBuffer } }))

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

describe('capturedClipboardImagePng', () => {
  it('leaves the clipboard read to the caller when no bytes were captured', () => {
    expect(capturedClipboardImagePng(undefined)).toBeNull()
  })

  it('saves a decodable captured PNG byte-for-byte', () => {
    const png = pngHeader(2, 3)
    createFromBuffer.mockReturnValueOnce({
      isEmpty: () => false,
      getSize: () => ({ width: 2, height: 3 })
    })
    expect(Array.from(capturedClipboardImagePng(png) ?? [])).toEqual(Array.from(png))
  })

  it.each([
    ['non-binary input', 'iVBORw0KGgo=', 'Clipboard image must be binary data'],
    ['an oversized payload', new Uint8Array(18 * 1024 * 1024 + 1), 'Clipboard image is too large'],
    [
      'a type paste events never carry',
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]),
      'Clipboard image could not be decoded'
    ],
    [
      'a truncated PNG header',
      pngHeader(1, 1).subarray(0, 16),
      'Clipboard image could not be decoded'
    ],
    ['a PNG over the pixel cap', pngHeader(10_000, 10_000), 'Clipboard image is too large']
  ])('rejects %s before decoding', (_name, input, message) => {
    expect(() => capturedClipboardImagePng(input)).toThrow(message)
  })
})
