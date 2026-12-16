import { beforeEach, expect, it, vi } from 'vitest'
import { showPreservedBranchToast } from './preserved-branch-toast'

const { toastWarning } = vi.hoisted(() => ({ toastWarning: vi.fn() }))
vi.mock('sonner', () => ({ toast: { warning: toastWarning, dismiss: vi.fn() } }))

beforeEach(() => {
  toastWarning.mockClear()
})

function shownCopy(reason?: 'detached-commits'): { title: string; description: string } {
  showPreservedBranchToast(
    { preservedBranch: { branchName: 'detached-scratch-abc1234', head: 'abc1234', reason } },
    { displayName: 'scratch', isMainWorktree: true },
    () => {}
  )
  const [title, options] = toastWarning.mock.lastCall ?? []
  return { title, description: options.description.props.description }
}

it("keeps the existing copy for a branch Git couldn't delete", () => {
  expect(shownCopy()).toEqual({
    title: 'Workspace deleted, branch kept',
    description: "Git couldn't safely delete it."
  })
})

it('says a detached workspace branch holds its unpushed commits', () => {
  expect(shownCopy('detached-commits')).toEqual({
    title: 'Workspace deleted, commits saved',
    description: 'Its unpushed commits are on this new branch.'
  })
})
