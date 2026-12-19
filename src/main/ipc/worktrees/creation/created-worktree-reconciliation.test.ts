import { expect, it } from 'vitest'
import {
  findCreatedWorktree,
  findCreatedWorktreeByPhysicalPath
} from './created-worktree-reconciliation'

const worktrees = [
  { path: '/real/repo/wt-feature', branch: 'refs/heads/other' },
  { path: '/real/repo/wt-other', branch: 'refs/heads/feature' }
]

const symlinkRealpath = async (path: string): Promise<string> =>
  path.startsWith('/sym/repo/') ? path.replace('/sym/repo/', '/real/repo/') : path

it('finds a checkout whose physical path differs from the symlinked request', async () => {
  expect(
    await findCreatedWorktreeByPhysicalPath(
      worktrees,
      '/sym/repo/wt-feature',
      'linux',
      symlinkRealpath
    )
  ).toBe(worktrees[0])
})

it('forgets a physical lookup that cannot resolve the request', async () => {
  const missing = async (): Promise<string> => {
    throw new Error('ENOENT')
  }
  expect(
    await findCreatedWorktreeByPhysicalPath(worktrees, '/sym/repo/wt-feature', 'linux', missing)
  ).toBeUndefined()
})

it('keeps the direct and branch fallbacks', () => {
  expect(findCreatedWorktree(worktrees, '/real/repo/wt-feature', 'missing', 'linux')).toBe(
    worktrees[0]
  )
  expect(findCreatedWorktree(worktrees, '/nowhere', 'feature', 'linux')).toBe(worktrees[1])
})

it('does not wait on a realpath that never settles', async () => {
  const never = (): Promise<string> => new Promise(() => {})
  expect(
    await findCreatedWorktreeByPhysicalPath(worktrees, '/sym/repo/wt-feature', 'linux', never, 0)
  ).toBeUndefined()
})
