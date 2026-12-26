import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openBotHome } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { openLinkedFileInEditor } from '@/components/terminal-pane/links/files/terminal-file-link-editor-open'
import { makeBot } from '../../automations/automations-page-fixtures'
import { openBotHomeFileAtLine } from './bot-share-go-to-line'

vi.mock('@/lib/bot-catalog', () => ({ openBotHome: vi.fn(() => true) }))
vi.mock('@/components/terminal-pane/links/files/terminal-file-link-editor-open', () => ({
  openLinkedFileInEditor: vi.fn(() => ({
    fileId: 'file-1',
    groupId: 'group-1',
    viewStateId: 'view-1'
  }))
}))

const initialState = useAppStore.getState()
const closeSettingsPage = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({
    ...initialState,
    closeSettingsPage,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'fw-local', name: 'Local Bot', folderPath: '/bots/local' }),
      makeFolderWorkspace({
        id: 'fw-remote',
        name: 'Remote Bot',
        folderPath: '/srv/bots/remote',
        executionHostId: 'runtime:paired-studio'
      })
    ]
  })
})

afterEach(() => {
  useAppStore.setState(initialState)
})

describe('openBotHomeFileAtLine', () => {
  it('passes the paired server runtimeEnvironmentId for a remote-hosted bot', () => {
    const bot = makeBot({ hostId: 'runtime:paired-studio', folderWorkspaceId: 'fw-remote' })

    expect(openBotHomeFileAtLine(bot, 'SOUL.md', 12)).toBe(true)
    expect(closeSettingsPage).toHaveBeenCalledTimes(1)
    expect(openLinkedFileInEditor).toHaveBeenCalledWith(
      {
        filePath: '/srv/bots/remote/SOUL.md',
        relativePath: 'SOUL.md',
        worktreeId: 'folder:fw-remote',
        runtimeEnvironmentId: 'paired-studio'
      },
      null,
      { line: 12, column: 1 },
      expect.any(Function)
    )
  })

  it('passes null runtimeEnvironmentId for a local bot', () => {
    const bot = makeBot({ hostId: 'local', folderWorkspaceId: 'fw-local' })

    expect(openBotHomeFileAtLine(bot, 'MEMORY.md', 4)).toBe(true)
    expect(openLinkedFileInEditor).toHaveBeenCalledWith(
      {
        filePath: '/bots/local/MEMORY.md',
        relativePath: 'MEMORY.md',
        worktreeId: 'folder:fw-local',
        runtimeEnvironmentId: null
      },
      null,
      { line: 4, column: 1 },
      expect.any(Function)
    )
  })

  it('returns false without closing settings when the bot home cannot open', () => {
    vi.mocked(openBotHome).mockReturnValueOnce(false)
    const bot = makeBot({ hostId: 'runtime:paired-studio', folderWorkspaceId: 'fw-remote' })

    expect(openBotHomeFileAtLine(bot, 'SOUL.md', 1)).toBe(false)
    expect(closeSettingsPage).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
  })
})
