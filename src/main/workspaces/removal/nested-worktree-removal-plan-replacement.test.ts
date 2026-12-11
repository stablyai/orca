import { expect, it, vi } from 'vitest'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { removeNestedWorktreePlanChildren } from './nested-worktree-removal-plan'

function worktree(path: string, branch: string): GitWorktreeInfo {
  return { path, head: '1111111', branch, isBare: false, isMainWorktree: false }
}

it('stops nested child deletion and reports replacementCheckoutAtPath without deleting later children', async () => {
  const deepest = worktree('/repo/parent/child-a/leaf', 'refs/heads/leaf')
  const replaced = worktree('/repo/parent/child-a', 'refs/heads/child-a')
  const sibling = worktree('/repo/parent/child-b', 'refs/heads/child-b')
  const parent = worktree('/repo/parent', 'refs/heads/parent')

  const removeChild = vi.fn(async (_worktreeId: string, child: GitWorktreeInfo) => {
    if (child.path === deepest.path) {
      return { preservedBranch: { branchName: 'leaf', head: '1111111' } }
    }
    if (child.path === replaced.path) {
      return { replacementCheckoutAtPath: true as const }
    }
    throw new Error(`unexpected child deletion: ${child.path}`)
  })

  const outcome = await removeNestedWorktreePlanChildren(
    'repo-1',
    [deepest, replaced, sibling, parent],
    removeChild
  )

  expect(outcome).toEqual({
    preserved: [
      { worktreeId: composeWorktreeId('repo-1', deepest.path), branchName: 'leaf', head: '1111111' }
    ],
    replacementCheckoutAtPath: true
  })
  expect(removeChild).toHaveBeenCalledTimes(2)
})
