import { expect, it } from 'vitest'
import type { RuntimeRepoSearchRefs } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { branchPickerRows, type BranchPickerRow } from './branch-picker-rows'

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

it('matches branches across Turkish casing and typographic apostrophes', () => {
  const localRows: BranchPickerRow[] = [
    { target: { kind: 'local', name: 'main' }, label: 'main', current: true },
    { target: { kind: 'local', name: 'İstanbul' }, label: 'İstanbul' },
    { target: { kind: 'local', name: 'Alex\u2019s-fix' }, label: 'Alex\u2019s-fix' }
  ]
  const localNames = new Set(localRows.map((row) => row.label))
  const labels = (query: string) =>
    branchPickerRows(localRows, localNames, null, query, true).map((row) => row.label)

  expect(labels('istanbul')).toEqual(['main', 'İstanbul', 'istanbul'])
  expect(labels("alex's")).toEqual(['main', 'Alex\u2019s-fix', "alex's"])
})
