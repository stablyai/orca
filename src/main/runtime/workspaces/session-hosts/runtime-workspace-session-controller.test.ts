import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { RuntimeWorkspaceSessionController } from './runtime-workspace-session-controller'

function makeSession(worktreeIds: string[]): WorkspaceSessionState {
  const tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] = {}
  for (const worktreeId of worktreeIds) {
    tabsByWorktree[worktreeId] = [
      {
        id: `tab:${worktreeId}`,
        ptyId: null,
        worktreeId,
        title: 'shell',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
  }
  return {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree,
    terminalLayoutsByTabId: {}
  }
}

describe('RuntimeWorkspaceSessionController.getHydrationTargets', () => {
  it('selects worktrees matching pre-indexed expired SSH lease tab IDs', () => {
    const worktreeIds = Array.from({ length: 10 }, (_, index) => `repo-1::/tmp/wt-${index}`)
    const session = makeSession(worktreeIds)
    const expiredMap = new Map<string, ReadonlySet<string | undefined>>([
      [worktreeIds[4]!, new Set([`tab:${worktreeIds[4]!}`])]
    ])
    const repos: Repo[] = [
      {
        id: 'repo-1',
        path: '/tmp/repo-1',
        displayName: 'Repo 1',
        badgeColor: '#000000',
        addedAt: 1
      }
    ]
    const store = {
      getRepos: () => repos,
      getFolderWorkspaces: () => [],
      getWorkspaceSessionHostIds: () => ['local'],
      getWorkspaceSession: () => session
    } as unknown as RuntimeStore

    const controller = new RuntimeWorkspaceSessionController({
      getStore: () => store,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: (_session, worktreeId, tabs, byWorktree) =>
        Boolean(byWorktree?.get(worktreeId)?.has(tabs[0]?.id)),
      collectRecentExpiredSshLeaseTabIdsByWorktree: () => expiredMap
    })

    const targets = controller.getHydrationTargets(false)
    expect([...targets.keys()]).toEqual([worktreeIds[4]])
  })
})
