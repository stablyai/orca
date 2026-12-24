// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { installAgentTurnRecentActivity } from './agent-turn-recent-activity'
import { selectWorkspaceLastActivityAt } from './workspace-activity-stamps'

it('counts each turn of the selected workspace once, at the time it happened', () => {
  const persist = vi.fn(async () => ({}))
  vi.stubGlobal('api', {
    worktrees: { updateMeta: persist },
    gh: { enqueuePRRefresh: async () => ({}) }
  })
  const worktree = makeWorktree({ id: 'repo-1::/wt-1', repoId: 'repo-1', lastActivityAt: 1 })
  const store = createTestStore()
  installAgentTurnRecentActivity(store)
  store.setState({
    repos: [{ id: 'repo-1', path: '/repo-1', displayName: 'repo-1', badgeColor: '', addedAt: 1 }],
    worktreesByRepo: { 'repo-1': [worktree] },
    activeWorktreeId: worktree.id
  })
  const report = (state: 'working' | 'blocked' | 'done', at: number, pane = '1'): number => {
    store
      .getState()
      .setAgentStatus(
        `tab-${pane}:${pane.repeat(8)}-1111-4111-8111-111111111111`,
        { state, prompt: 'p', agentType: 'codex' },
        undefined,
        { updatedAt: at, stateStartedAt: at },
        { worktreeId: worktree.id }
      )
    return selectWorkspaceLastActivityAt(store.getState().worktreeActivityStamps, worktree)
  }
  const start = Date.UTC(2026, 0, 1)

  expect(report('working', start)).toBe(start)
  expect(report('blocked', start + 60_000)).toBe(start + 60_000)
  // Approving a prompt resumes the same turn.
  expect(report('working', start + 120_000)).toBe(start + 60_000)
  expect(report('done', start + 180_000)).toBe(start + 180_000)
  // A replayed row from before the last counted turn is not new work.
  expect(report('working', start + 90_000, '2')).toBe(start + 180_000)
  expect(persist).toHaveBeenCalledTimes(3)
})
