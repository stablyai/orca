import { expect, it } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { buildResourcePtyRows, groupResourcePtyRows } from './resource-pty-view-model'

it('orders workspaces by their live activity stamp, not the stale record', () => {
  const older = makeWorktree({ id: 'repo::/older', repoId: 'repo', lastActivityAt: 1 })
  const newer = makeWorktree({ id: 'repo::/newer', repoId: 'repo', lastActivityAt: 2 })
  const store = createTestStore()
  store.setState({ worktreesByRepo: { repo: [older, newer] } })
  store.getState().bumpWorktreeActivity(older.id)
  const rows = buildResourcePtyRows({
    sessions: [older, newer].map(
      (worktree): PtyListedSession => ({
        id: `pty-${worktree.id}`,
        cwd: '/tmp',
        title: 'shell',
        worktreeId: worktree.id,
        agentOwnership: 'absent'
      })
    ),
    bindings: { tabsByWorktree: {}, ptyIdsByTabId: {}, workspaceSessionReady: true },
    worktrees: [older, newer],
    repos: [],
    projectGroups: [],
    runtimePaneTitlesByTabId: {},
    activityStamps: store.getState()
  })
  expect(groupResourcePtyRows(rows)[0]!.workspaces.map((workspace) => workspace.id)).toEqual([
    older.id,
    newer.id
  ])
})
