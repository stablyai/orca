import { expect, it, vi } from 'vitest'
import { printPreservedBranchWarning } from './worktree-removal-warnings'

function printed(print: () => void): string[] {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  print()
  const lines = error.mock.calls.map(([line]) => String(line))
  error.mockRestore()
  return lines
}

it('says a kept branch is one Git could not delete, and a detached one holds saved commits', () => {
  expect(
    printed(() => printPreservedBranchWarning({ preservedBranch: { branchName: 'feat' } }, false))
  ).toEqual(['warning: local branch "feat" was kept because Git could not safely delete it'])
  expect(
    printed(() =>
      printPreservedBranchWarning(
        { preservedBranch: { branchName: 'detached-scratch-abc1234', reason: 'detached-commits' } },
        false
      )
    )
  ).toEqual([
    'warning: saved the workspace\'s unpushed commits on new local branch "detached-scratch-abc1234"'
  ])
  expect(
    printed(() =>
      printPreservedBranchWarning(
        { preservedBranch: { branchName: 'detached-scratch-abc1234', reason: 'detached-commits' } },
        true
      )
    )
  ).toEqual([])
  expect(
    printed(() => printPreservedBranchWarning({ branchDeleteOutcome: 'checked-out' }, false))
  ).toEqual(['warning: local branch was kept because it is checked out in another worktree'])
  expect(
    printed(() => printPreservedBranchWarning({ branchDeleteOutcome: 'preserved' }, false))
  ).toEqual(['warning: local branch was kept'])
})
