import { expect, it, vi } from 'vitest'
import type * as WorktreeRecords from '../../../git/worktrees/catalog/worktree-list-from-records'
import { prepareUnlessDistroStopped } from './worktree-preparation-stopped-distro'

const linked = vi.hoisted((): { inStoppedDistro: boolean } => ({ inStoppedDistro: false }))

vi.mock('../../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  mayWorktreeWorkStartDistro: async () => linked.inStoppedDistro
}))

it('prepares no checkout while another worktree of the project is in a stopped distro', async () => {
  const args = {
    repoPath: '/repo',
    workspaceRoot: '/workspaces',
    baseBranch: 'main',
    canonicalBase: 'refs/heads/main',
    options: {}
  }
  const start = vi.fn(async () => {})
  linked.inStoppedDistro = true
  await prepareUnlessDistroStopped(args, start)
  expect(start).not.toHaveBeenCalled()

  linked.inStoppedDistro = false
  await prepareUnlessDistroStopped(args, start)
  expect(start).toHaveBeenCalledOnce()
})
