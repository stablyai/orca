import { describe, expect, it, vi } from 'vitest'
import { capturedClipboardImagePng, readPasteImagePng } from './clipboard-native-image'

const createFromBuffer = vi.hoisted(() =>
  vi.fn((_buffer: Buffer): unknown => {
    throw new Error('reached the native decoder')
  })
)
vi.mock('electron', () => ({ nativeImage: { createFromBuffer } }))

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function chunk(type: string, data: number[] = []): number[] {
  const length = data.length
  const lengthBytes = [length >>> 24, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff]
  return [...lengthBytes, ...Buffer.from(type, 'latin1'), ...data, 0, 0, 0, 0]
}

function ihdr(width: number, height: number): number[] {
  const data = new Uint8Array(13)
  const view = new DataView(data.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  return chunk('IHDR', Array.from(data))
}

function png(...chunks: number[][]): Uint8Array {
  return new Uint8Array([...PNG_SIGNATURE, ...chunks.flat()])
}

describe('capturedClipboardImagePng', () => {
  it('leaves the clipboard read to the caller when no bytes were captured', () => {
    expect(capturedClipboardImagePng(undefined)).toBeNull()
  })

  it('saves a decodable captured PNG without its source app metadata', () => {
    const author = chunk('tEXt', Array.from(Buffer.from('Author')))
    const xmp = chunk('iTXt', Array.from(Buffer.from('XML:com.adobe.xmp')))
    const exif = chunk('eXIf', [0x4d, 0x4d])
    const pixels = chunk('IDAT', [1, 2, 3])
    createFromBuffer.mockReturnValueOnce({
      isEmpty: () => false,
      getSize: () => ({ width: 2, height: 3 })
    })
    const saved = capturedClipboardImagePng(
      png(ihdr(2, 3), author, pixels, xmp, exif, chunk('IEND'))
    )
    expect(Array.from(saved ?? [])).toEqual(Array.from(png(ihdr(2, 3), pixels, chunk('IEND'))))
  })

  it.each([
    ['non-binary input', 'iVBORw0KGgo=', 'Clipboard image must be binary data'],
    ['an oversized payload', new Uint8Array(18 * 1024 * 1024 + 1), 'Clipboard image is too large'],
    [
      'a PNG over the pixel cap',
      png(ihdr(10_000, 10_000), chunk('IEND')),
      'Clipboard image is too large'
    ]
  ])('rejects %s before decoding', (_name, input, message) => {
    expect(() => capturedClipboardImagePng(input)).toThrow(message)
  })

  it.each([
    ['a type paste events never carry', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])],
    ['a truncated PNG header', png(ihdr(1, 1), chunk('IEND')).subarray(0, 16)],
    ['a PNG with no IEND', png(ihdr(1, 1), chunk('IDAT', [1]))]
  ])('leaves %s to the clipboard read without decoding it', (_name, input) => {
    expect(capturedClipboardImagePng(input)).toBeNull()
  })
})

describe('readPasteImagePng', () => {
  it('saves the native clipboard image when the captured PNG is malformed', async () => {
    const clipboardPng = Buffer.from(png(ihdr(2, 3), chunk('IEND')))
    const nativePng = Buffer.from('native clipboard png')
    createFromBuffer.mockReturnValueOnce({
      isEmpty: () => false,
      getSize: () => ({ width: 2, height: 3 }),
      toPNG: () => nativePng
    })
    const reader = {
      availableFormats: async () => ['image/png'],
      readBuffer: async (format: string) =>
        format === 'image/png' ? clipboardPng : Buffer.alloc(0),
      has: async () => false,
      readHtml: async () => ''
    }
    const missingIend = png(ihdr(2, 3), chunk('IDAT', [1, 2, 3]))

    expect(await readPasteImagePng(missingIend, reader)).toBe(nativePng)
    expect(createFromBuffer).toHaveBeenLastCalledWith(clipboardPng)
  })
})
