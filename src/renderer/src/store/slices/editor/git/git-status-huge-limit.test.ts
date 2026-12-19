import { expect, it } from 'vitest'
import { buildWorktreeRenameState } from '../../worktrees/session/worktree-identity-rename-state'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import { DEFAULT_GIT_STATUS_LIMIT } from '../../../../../../shared/git/status/git-status-limit'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'

it('names the cap, not the listed rows, when index rows past the cap are listed', () => {
  const store = createEditorTabsStore()
  const entries: GitStatusEntry[] = Array.from(
    { length: DEFAULT_GIT_STATUS_LIMIT + 2 },
    (_, index) => ({ path: `f${index}`, status: 'modified', area: 'staged' })
  )
  store
    .getState()
    .setGitStatus('wt-1', { entries, conflictOperation: 'unknown', didHitLimit: true })
  expect(store.getState().gitStatusHugeByWorktree['wt-1']).toEqual({
    limit: DEFAULT_GIT_STATUS_LIMIT
  })

  store.getState().setGitStatus('wt-1', {
    entries: entries.slice(0, 3),
    conflictOperation: 'unknown',
    didHitLimit: true
  })
  expect(store.getState().gitStatusHugeByWorktree['wt-1']).toEqual({ limit: 3 })
})

it('carries capped status, rows and source owner to the renamed worktree', () => {
  const store = createEditorTabsStore()
  const oldId = 'repo-1::/repo/topic'
  const newId = 'repo-1::/repo/renamed'
  const entries: GitStatusEntry[] = [{ path: 'partial.ts', status: 'modified', area: 'unstaged' }]
  store.setState({ lastVisitedAtByWorktreeId: {}, everActivatedWorktreeIds: new Set() })
  store
    .getState()
    .setGitStatus(oldId, { entries, conflictOperation: 'unknown', didHitLimit: true }, 'local')

  store.setState((state) => buildWorktreeRenameState(state, oldId, newId))

  const state = store.getState()
  expect(state.gitStatusHugeByWorktree).toEqual({ [newId]: { limit: 1 } })
  expect(state.gitStatusByWorktree).toEqual({ [newId]: entries })
  expect(state.gitStatusOwnerByWorktree).toEqual({ [newId]: 'local' })
})
