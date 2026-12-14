import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { paneClaudeTarget } from './terminal-pane-claude-target'

const WSL_PATH = '\\\\wsl.localhost\\Ubuntu\\home\\me\\project'

function folder(id: string, folderPath: string, executionHostId: ExecutionHostId): FolderWorkspace {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only these folder fields.
  return { id, folderPath, executionHostId, projectGroupId: 'group' } as FolderWorkspace
}

function terminalTab(entityId: string, worktreeId: string, executionHostId?: ExecutionHostId): Tab {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only these tab fields.
  return { entityId, worktreeId, executionHostId, contentType: 'terminal' } as Tab
}

function seed(tabs: Tab[], folderWorkspaces: FolderWorkspace[], worktrees: Worktree[] = []): void {
  useAppStore.setState({
    unifiedTabsByWorktree: Object.fromEntries(tabs.map((tab) => [tab.worktreeId, [tab]])),
    tabsByWorktree: {},
    folderWorkspaces,
    projectGroups: [],
    repos: [],
    worktreesByRepo: { repo: worktrees }
  })
}

describe('paneClaudeTarget', () => {
  beforeEach(() => seed([], []))

  it('resolves folder workspaces alongside git worktrees', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only these worktree fields.
    const gitWorktree = { id: 'repo::/repo', repoId: 'repo', path: '/repo' } as Worktree
    seed(
      [
        terminalTab('posix', 'folder:posix'),
        terminalTab('wsl', 'folder:wsl'),
        terminalTab('git', gitWorktree.id)
      ],
      [folder('posix', '/home/me/project', 'local'), folder('wsl', WSL_PATH, 'local')],
      [gitWorktree]
    )

    expect(paneClaudeTarget('posix')).toEqual({ runtime: 'host' })
    expect(paneClaudeTarget('wsl')).toEqual({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(paneClaudeTarget('git')).toEqual({ runtime: 'host' })
    expect(paneClaudeTarget('closed')).toBeNull()

    // A WSL shell opened on a Windows drive must not be judged by the Windows host's Claude.
    useAppStore.setState({
      tabsByWorktree: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only these terminal fields.
        'folder:posix': [{ id: 'posix', shellOverride: 'wsl.exe' } as TerminalTab]
      }
    })
    expect(paneClaudeTarget('posix')).toBeNull()
  })

  it("reads the folder copy on the tab's host when two hosts share its id", () => {
    const copies = [folder('twin', WSL_PATH, 'local'), folder('twin', '/srv/project', 'ssh:box')]

    seed([terminalTab('tab', 'folder:twin', 'local')], copies)
    expect(paneClaudeTarget('tab')).toEqual({ runtime: 'wsl', wslDistro: 'Ubuntu' })

    seed([terminalTab('tab', 'folder:twin', 'ssh:box')], copies)
    expect(paneClaudeTarget('tab')).toEqual({ runtime: 'host' })
  })
})
