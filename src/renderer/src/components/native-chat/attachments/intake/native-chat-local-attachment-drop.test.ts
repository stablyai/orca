import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '#shared/agent-session/agent-session-attachments'
import { wslDistroWindowsPathAccess } from '#shared/file-access/windows-path-access'
import { clearIntakeRefusals, getIntakeRefusals } from '../uploads/native-chat-upload-refusal-copy'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'

const WSL = wslDistroWindowsPathAccess('Ubuntu')
const WSL_OWNER = {
  kind: 'runtime-session' as const,
  sessionId: 'wsl-session',
  environmentId: 'wsl:Ubuntu',
  pairingRevision: 1
}
const SCOPE = 'agent-session:wsl-session'

afterEach(() => {
  clearIntakeRefusals(SCOPE)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WSL local attachment drop path references', () => {
  it('attaches dropped WSL folders as Linux host path references without size refusal or upload', async () => {
    const upload = vi.fn()
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: async () => ({
            size: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1,
            isDirectory: true,
            mtime: 0,
            mode: 0o755
          }),
          readFileChunk: async () => {
            throw new Error('EISDIR: illegal operation on a directory')
          },
          uploadPathsToAgentSessionAttachments: upload
        }
      }
    })

    const attachedPaths: string[] = []
    const referencedChips: { id: string; path: string }[] = []
    const claimedPaths = new Set<string>()
    const setNotice = vi.fn()

    await attachNativeChatLocalAttachmentPaths({
      reserved: [
        { path: String.raw`\\wsl.localhost\Ubuntu\home\dev\shots.png`, chipId: 'dir-img' },
        { path: String.raw`\\wsl.localhost\Ubuntu\home\dev\docs`, chipId: 'dir-docs' }
      ],
      owner: WSL_OWNER,
      wsl: WSL,
      draftScopeKey: SCOPE,
      chips: {
        begin: () => null,
        has: () => true,
        resolve: () => true,
        drop: () => true,
        attachReferences: (items) => {
          referencedChips.push(...items)
          return true
        }
      },
      claimedPaths,
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths: (paths, _connectionId, options) => {
        attachedPaths.push(...paths)
        options?.operation?.apply(() => {})
      },
      setNotice
    })

    expect(attachedPaths).toEqual(['/home/dev/shots.png', '/home/dev/docs'])
    expect(referencedChips).toEqual([
      { id: 'dir-img', path: '/home/dev/shots.png' },
      { id: 'dir-docs', path: '/home/dev/docs' }
    ])
    expect(claimedPaths.size).toBe(0)
    expect(getIntakeRefusals(SCOPE)).toEqual([])
    expect(upload).not.toHaveBeenCalled()
    expect(setNotice).not.toHaveBeenCalled()
  })

  it('attaches a dropped non-image WSL document as a Linux host path reference even above upload limit', async () => {
    const upload = vi.fn()
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: async () => ({
            size: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1,
            isDirectory: false,
            mtime: 0,
            mode: 0o644
          }),
          readFileChunk: async () => ({
            contentBase64: 'Iw==',
            bytesRead: 1,
            eof: false
          }),
          uploadPathsToAgentSessionAttachments: upload
        }
      }
    })

    const attachedPaths: string[] = []
    const referencedChips: { id: string; path: string }[] = []
    const setNotice = vi.fn()

    await attachNativeChatLocalAttachmentPaths({
      reserved: [{ path: String.raw`\\wsl.localhost\Ubuntu\home\dev\notes.md`, chipId: 'doc-1' }],
      owner: WSL_OWNER,
      wsl: WSL,
      draftScopeKey: SCOPE,
      chips: {
        begin: () => null,
        has: () => true,
        resolve: () => true,
        drop: () => true,
        attachReferences: (items) => {
          referencedChips.push(...items)
          return true
        }
      },
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths: (paths, _connectionId, options) => {
        attachedPaths.push(...paths)
        options?.operation?.apply(() => {})
      },
      setNotice
    })

    expect(attachedPaths).toEqual(['/home/dev/notes.md'])
    expect(referencedChips).toEqual([{ id: 'doc-1', path: '/home/dev/notes.md' }])
    expect(getIntakeRefusals(SCOPE)).toEqual([])
    expect(upload).not.toHaveBeenCalled()
    expect(setNotice).not.toHaveBeenCalled()
  })
})
