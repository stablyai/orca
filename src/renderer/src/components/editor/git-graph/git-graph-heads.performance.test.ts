// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createEditorTabsStore } from '@/store/slices/editor/editor-slice-test-harness'
import { gitGraphScope } from '@/lib/source-control/graph/git-graph-tab'
import { gitGraphHeadsKey } from './git-graph-workspace-navigation'

// #53682: retained graphs serialized every sibling on each editor dirty transition.
it('reads each head once across graphs sharing a catalog and host', () => {
  let reads = 0
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...makeWorktree({ id: `repo-1::/r${i}`, repoId: 'repo-1', path: `/r${i}` }),
    get head() {
      reads++
      return `h${i}`
    }
  }))
  const state = { ...createEditorTabsStore().getState(), worktreesByRepo: { 'repo-1': rows } }
  const scopes = rows.map((row) => gitGraphScope(row.id, state))
  reads = 0
  for (const scope of scopes) {
    gitGraphHeadsKey(scope, state)
    gitGraphHeadsKey(scope, state)
  }
  expect(reads).toBe(20)
})
