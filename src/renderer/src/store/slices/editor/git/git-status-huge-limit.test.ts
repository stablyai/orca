import { expect, it } from 'vitest'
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
