import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLIPBOARD_IMAGE_MAX_BASE64_CHARS,
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES
} from '../../../../../../shared/clipboard/clipboard-image'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'

const STORED = '/user-data/agent-session-attachments/upload-1/orca-paste-1.png'

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

function jpegHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(15)
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08], 0)
  const view = new DataView(bytes.buffer)
  view.setUint16(7, height)
  view.setUint16(9, width)
  bytes.set([0x01, 0x01, 0x11, 0x00], 11)
  return bytes
}

const PNG = pngHeader(16, 16)

async function attach(
  source: string,
  options: {
    bytes?: Uint8Array
    content?: string
    statSize?: number
    bitmapSize?: { width: number; height: number }
    decodeError?: Error
  } = {}
): Promise<{
  attached: string[]
  reads: number
  decodes: number
  closed: number
  saved: Map<string, Uint8Array>
}> {
  const bytes = options.bytes ?? PNG
  const saved = new Map<string, Uint8Array>()
  const attachResolvedPaths = vi.fn()
  const readFile = vi.fn(async () => ({
    content: options.content ?? btoa(String.fromCharCode(...bytes)),
    isBinary: true
  }))
  const close = vi.fn()
  const createImageBitmap = vi.fn(async () => {
    if (options.decodeError) {
      throw options.decodeError
    }
    const { width, height } = options.bitmapSize ?? { width: 16, height: 16 }
    return { width, height, close }
  })
  vi.stubGlobal('createImageBitmap', createImageBitmap)
  vi.stubGlobal('window', {
    api: {
      fs: {
        stat: async () => ({ size: options.statSize ?? bytes.byteLength, isDirectory: false }),
        readFile
      },
      ui: {
        saveClipboardImageAsTempFile: async (args: { eventImageBytes: Uint8Array }) => {
          saved.set(STORED, args.eventImageBytes)
          return STORED
        }
      }
    }
  })
  await attachNativeChatLocalAttachmentPaths({
    reserved: [{ path: source, chipId: 'chip-1' }],
    owner: { kind: 'local', structuredSessionId: 'session-1' },
    chips: {
      begin: () => 'chip-1',
      resolve: () => true,
      drop: () => true,
      attachReferences: () => true
    },
    claimedPaths: new Set(),
    isAbandoned: () => false,
    ownerStillCurrent: () => true,
    attachResolvedPaths,
    setNotice: () => undefined
  })
  return {
    attached: attachResolvedPaths.mock.calls[0]?.[0],
    reads: readFile.mock.calls.length,
    decodes: createImageBitmap.mock.calls.length,
    closed: close.mock.calls.length,
    saved
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('attachNativeChatLocalAttachmentPaths', () => {
  it("attaches a structured chat's own copy of an image file, so a deleted source still sends", async () => {
    const { attached, decodes, closed, saved } = await attach('/caches/screenshot-tool/shot.png')
    expect(attached).toEqual([STORED])
    expect(saved.get(STORED)).toEqual(PNG)
    expect(decodes).toBe(1)
    expect(closed).toBe(1)

    const jpeg = jpegHeader(320, 240)
    const jpegResult = await attach('/caches/screenshot-tool/photo.jpg', {
      bytes: jpeg,
      bitmapSize: { width: 320, height: 240 }
    })
    expect(jpegResult.attached).toEqual([STORED])
    expect(jpegResult.saved.get(STORED)).toEqual(jpeg)
    expect(jpegResult.decodes).toBe(1)
    expect(jpegResult.closed).toBe(1)
  })

  it('attaches a file that is not a PNG or JPEG by its path, without reading it', async () => {
    const { attached, reads, decodes } = await attach('/documents/report.pdf')
    expect(attached).toEqual(['/documents/report.pdf'])
    expect(reads).toBe(0)
    expect(decodes).toBe(0)
  })

  it('keeps the original path without decoding when a PNG or JPEG exceeds the paste pixel limit or lacks valid dimensions', async () => {
    const largePng = await attach('/caches/screenshot-tool/huge.png', {
      bytes: pngHeader(12_000, 12_000)
    })
    expect(largePng.attached).toEqual(['/caches/screenshot-tool/huge.png'])
    expect(largePng.decodes).toBe(0)
    expect(largePng.saved.size).toBe(0)

    const largeJpeg = await attach('/caches/screenshot-tool/huge.jpg', {
      bytes: jpegHeader(12_000, 12_000)
    })
    expect(largeJpeg.attached).toEqual(['/caches/screenshot-tool/huge.jpg'])
    expect(largeJpeg.decodes).toBe(0)
    expect(largeJpeg.saved.size).toBe(0)

    const truncatedPng = await attach('/caches/screenshot-tool/truncated.png', {
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    })
    expect(truncatedPng.attached).toEqual(['/caches/screenshot-tool/truncated.png'])
    expect(truncatedPng.decodes).toBe(0)
    expect(truncatedPng.saved.size).toBe(0)
  })

  it('keeps the original path without decoding when the image exceeds the paste byte limit', async () => {
    const oversizedStat = await attach('/caches/screenshot-tool/big.png', {
      statSize: CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1
    })
    expect(oversizedStat.attached).toEqual(['/caches/screenshot-tool/big.png'])
    expect(oversizedStat.reads).toBe(0)
    expect(oversizedStat.decodes).toBe(0)
    expect(oversizedStat.saved.size).toBe(0)

    const grewAfterStat = await attach('/caches/screenshot-tool/grew.png', {
      content: 'A'.repeat(CLIPBOARD_IMAGE_MAX_BASE64_CHARS + 4)
    })
    expect(grewAfterStat.attached).toEqual(['/caches/screenshot-tool/grew.png'])
    expect(grewAfterStat.reads).toBe(1)
    expect(grewAfterStat.decodes).toBe(0)
    expect(grewAfterStat.saved.size).toBe(0)
  })

  it('keeps the original path when decoding fails', async () => {
    const result = await attach('/caches/screenshot-tool/corrupt.png', {
      decodeError: new Error('Invalid image')
    })
    expect(result.attached).toEqual(['/caches/screenshot-tool/corrupt.png'])
    expect(result.decodes).toBe(1)
    expect(result.saved.size).toBe(0)
  })
})
