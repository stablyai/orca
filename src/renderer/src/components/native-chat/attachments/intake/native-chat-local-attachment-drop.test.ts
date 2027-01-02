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
})

describe('WSL local attachment drop path references', () => {
  it('attaches dropped WSL folders and oversized documents as Linux path references', async () => {
    const upload = vi.fn()
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: async ({ filePath }: { filePath: string }) => ({
            size: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1,
            isDirectory: filePath.endsWith('shots.png')
          }),
          readFileChunk: async () => ({ contentBase64: 'Iw==', bytesRead: 1, eof: false }),
          uploadPathsToAgentSessionAttachments: upload
        }
      }
    })

    const attachedPaths: string[] = []
    const referencedChips: { id: string; path: string }[] = []
    const setNotice = vi.fn()

    await attachNativeChatLocalAttachmentPaths({
      reserved: [
        { path: String.raw`\\wsl.localhost\Ubuntu\home\dev\shots.png`, chipId: 'dir-img' },
        { path: String.raw`\\wsl.localhost\Ubuntu\home\dev\notes.md`, chipId: 'doc' }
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
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths: (paths, _connectionId, options) => {
        attachedPaths.push(...paths)
        options?.operation?.apply(() => {})
      },
      setNotice
    })

    expect(attachedPaths).toEqual(['/home/dev/shots.png', '/home/dev/notes.md'])
    expect(referencedChips).toEqual([
      { id: 'dir-img', path: '/home/dev/shots.png' },
      { id: 'doc', path: '/home/dev/notes.md' }
    ])
    expect(getIntakeRefusals(SCOPE)).toEqual([])
    expect(upload).not.toHaveBeenCalled()
    expect(setNotice).not.toHaveBeenCalled()
  })
})
