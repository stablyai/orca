import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const STORED = '/user-data/agent-session-attachments/upload-1/orca-paste-1.png'

async function attach(source: string): Promise<{
  attached: string[]
  reads: number
  saved: Map<string, Uint8Array>
}> {
  const saved = new Map<string, Uint8Array>()
  const attachResolvedPaths = vi.fn()
  const readFile = vi.fn(async () => ({
    content: btoa(String.fromCharCode(...PNG)),
    isBinary: true
  }))
  vi.stubGlobal('createImageBitmap', async () => ({ close: () => undefined }))
  vi.stubGlobal('window', {
    api: {
      fs: {
        stat: async () => ({ size: PNG.byteLength }),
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
    saved
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('attachNativeChatLocalAttachmentPaths', () => {
  it("attaches a structured chat's own copy of an image file, so a deleted source still sends", async () => {
    const { attached, saved } = await attach('/caches/screenshot-tool/shot.png')
    expect(attached).toEqual([STORED])
    expect(saved.get(STORED)).toEqual(PNG)
  })

  it('attaches a file that is not a PNG or JPEG by its path, without reading it', async () => {
    const { attached, reads } = await attach('/documents/report.pdf')
    expect(attached).toEqual(['/documents/report.pdf'])
    expect(reads).toBe(0)
  })
})
