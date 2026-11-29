import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { Bot } from '../../../../../shared/bot-types'
import { notifyBlockedFolderWorkspacePath } from './folder-workspace-path-status'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
const bots = vi.hoisted(() => ({ list: [] as unknown[], enabled: true }))
vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBots: () => bots.list }))
vi.mock('@/lib/bots-enabled', () => ({ selectBotsEnabled: () => bots.enabled }))

const folder = { id: 'fw-scout', folderPath: '/Users/example/.orca/bots/scout' }
const missing = { exists: false, reason: 'missing', path: folder.folderPath } as const

function withBot(hostId = 'local'): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notice reads only these fields.
  bots.list = [{ name: 'Scout', folderWorkspaceId: folder.id, hostId } as unknown as Bot]
}

afterEach(() => {
  bots.list = []
  bots.enabled = true
  vi.mocked(toast.error).mockReset()
})

describe('notifyBlockedFolderWorkspacePath', () => {
  it("says a bot's Home didn't open in one line, without its path or re-import advice", () => {
    withBot()
    notifyBlockedFolderWorkspacePath(missing, folder, 'local')
    expect(toast.error).toHaveBeenCalledWith("Couldn't open Home", {
      id: 'folder-path-blocked:local:fw-scout',
      description: 'Its folder was moved or deleted.'
    })
  })

  it('keeps the folder workspace copy for a plain folder', () => {
    notifyBlockedFolderWorkspacePath(missing, folder)
    expect(toast.error).toHaveBeenCalledWith('Folder not found', {
      id: 'folder-path-blocked::fw-scout',
      description: `Orca cannot find ${folder.folderPath}. Remove and re-import this folder workspace.`
    })
  })

  it('treats a Home as a plain folder with bots off, or on another host', () => {
    withBot('runtime:env-1')
    notifyBlockedFolderWorkspacePath(missing, folder, 'local')
    bots.enabled = false
    notifyBlockedFolderWorkspacePath(missing, folder, 'runtime:env-1')
    for (const [title] of vi.mocked(toast.error).mock.calls) {
      expect(title).toBe('Folder not found')
    }
  })

  it('replaces, not stacks, a repeated notice for the same folder', () => {
    withBot()
    notifyBlockedFolderWorkspacePath(missing, folder, 'local')
    notifyBlockedFolderWorkspacePath(missing, folder, 'local')
    const ids = vi.mocked(toast.error).mock.calls.map(([, options]) => options?.id)
    expect(new Set(ids).size).toBe(1)
  })
})
