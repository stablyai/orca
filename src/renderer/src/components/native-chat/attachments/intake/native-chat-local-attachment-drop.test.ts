import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const SOURCE = '/caches/screenshot-tool/shot.png'
const STORED = '/user-data/agent-session-attachments/upload-1/orca-paste-1.png'

async function attach(): Promise<{
  attached: string[]
  saved: Map<string, Uint8Array>
}> {
  const saved = new Map<string, Uint8Array>()
  const attachResolvedPaths = vi.fn()
  vi.stubGlobal('createImageBitmap', async () => ({ close: () => undefined }))
  vi.stubGlobal('window', {
    api: {
      fs: {
        stat: async () => ({ size: PNG.byteLength }),
        readFile: async () => ({ content: btoa(String.fromCharCode(...PNG)), isBinary: true })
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
    reserved: [{ path: SOURCE, chipId: 'chip-1' }],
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
  return { attached: attachResolvedPaths.mock.calls[0]?.[0], saved }
}

afterEach(() => vi.unstubAllGlobals())

describe('attachNativeChatLocalAttachmentPaths', () => {
  it("attaches a structured chat's own copy of an image file, so a deleted source still sends", async () => {
    const { attached, saved } = await attach()
    expect(attached).toEqual([STORED])
    expect(saved.get(STORED)).toEqual(PNG)
  })
})
