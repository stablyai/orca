import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { notifyBlockedFolderWorkspacePath } from './folder-workspace-path-status'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const folder = { id: 'fw-scout', folderPath: '/Users/example/.orca/bots/scout' }
const blocked = (reason: 'missing' | 'not-directory' | 'ambiguous-connection') =>
  ({ exists: false, reason, path: folder.folderPath }) as const

afterEach(() => {
  vi.mocked(toast.error).mockReset()
})

describe('notifyBlockedFolderWorkspacePath', () => {
  it("says a bot's Home didn't open in one line per reason, without its path or re-import advice", () => {
    for (const reason of ['missing', 'not-directory', 'ambiguous-connection'] as const) {
      notifyBlockedFolderWorkspacePath(blocked(reason), folder, { host: 'local', botHome: true })
    }
    expect(vi.mocked(toast.error).mock.calls).toEqual([
      [
        "Couldn't open Home",
        {
          id: 'folder-path-blocked:local:fw-scout',
          description: 'Its folder was moved or deleted.'
        }
      ],
      [
        "Couldn't open Home",
        { id: 'folder-path-blocked:local:fw-scout', description: 'Its path is no longer a folder.' }
      ],
      [
        "Couldn't open Home",
        {
          id: 'folder-path-blocked:local:fw-scout',
          description: "Orca can't check its folder right now."
        }
      ]
    ])
  })

  it('keeps the folder workspace copy for a plain folder', () => {
    notifyBlockedFolderWorkspacePath(blocked('missing'), folder, { host: 'local', botHome: false })
    expect(toast.error).toHaveBeenCalledWith('Folder not found', {
      id: 'folder-path-blocked:local:fw-scout',
      description: `Orca cannot find ${folder.folderPath}. Remove and re-import this folder workspace.`
    })
  })

  it('keys the notice by host, so twins on two hosts never replace each other', () => {
    notifyBlockedFolderWorkspacePath(blocked('missing'), folder, { host: 'local', botHome: false })
    notifyBlockedFolderWorkspacePath(blocked('missing'), folder, {
      host: 'runtime:env-1',
      botHome: false
    })
    expect(vi.mocked(toast.error).mock.calls.map(([, options]) => options?.id)).toEqual([
      'folder-path-blocked:local:fw-scout',
      'folder-path-blocked:runtime:env-1:fw-scout'
    ])
  })
})
