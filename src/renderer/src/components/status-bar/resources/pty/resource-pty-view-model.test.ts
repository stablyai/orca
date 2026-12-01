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
    sessions: [older, newer].map((worktree): PtyListedSession => ({
      id: `pty-${worktree.id}`,
      cwd: '/tmp',
      title: 'shell',
      worktreeId: worktree.id,
      agentOwnership: 'absent'
    })),
    bindings: {
      tabsByWorktree: {
        [older.id]: [
          {
            id: 'tab-older',
            ptyId: `pty-${older.id}`,
            worktreeId: older.id,
            title: 'Terminal 1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [newer.id]: [
          {
            id: 'tab-newer',
            ptyId: `pty-${newer.id}`,
            worktreeId: newer.id,
            title: 'Terminal 1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      ptyIdsByTabId: {
        'tab-older': [`pty-${older.id}`],
        'tab-newer': [`pty-${newer.id}`]
      },
      workspaceSessionReady: true
    },
    worktrees: [older, newer],
    repos: [],
    projectGroups: [],
    activityStamps: store.getState()
  })
  expect(groupResourcePtyRows(rows).map((group) => group.key)).toEqual([
    `workspace:${older.id}`,
    `workspace:${newer.id}`
  ])
})
