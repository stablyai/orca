import { expect, it } from 'vitest'
import type { RuntimeRepoSearchRefs } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { branchPickerRows } from './branch-picker-rows'

function runnableTargets(remote: RuntimeRepoSearchRefs | null, settled: boolean) {
  return branchPickerRows([], new Set(['main']), remote, 'teammate-fix', settled)
    .filter((row) => !row.searching)
    .map((row) => row.target)
}

it('offers to create a typed branch only once no existing branch can have that name', () => {
  const found: RuntimeRepoSearchRefs = {
    refs: ['refs/remotes/origin/teammate-fix'],
    refDetails: [{ refName: 'refs/remotes/origin/teammate-fix', localBranchName: 'teammate-fix' }],
    truncated: false
  }
  const none: RuntimeRepoSearchRefs = { refs: [], refDetails: [], truncated: false }

  expect(runnableTargets(null, false)).toEqual([])
  expect(runnableTargets(found, true)).toEqual([{ kind: 'remote', name: 'origin/teammate-fix' }])
  expect(runnableTargets(none, true)).toEqual([{ kind: 'new', name: 'teammate-fix' }])
  expect(runnableTargets(null, true)).toEqual([{ kind: 'new', name: 'teammate-fix' }])
})
