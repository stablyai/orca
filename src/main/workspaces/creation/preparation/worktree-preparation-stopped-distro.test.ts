import { expect, it, vi } from 'vitest'
import type * as WorktreeRecords from '../../../git/worktrees/catalog/worktree-list-from-records'
import { prepareUnlessDistroStopped } from './worktree-preparation-stopped-distro'

const linked = vi.hoisted((): { stoppedDistro: string | null } => ({ stoppedDistro: null }))

vi.mock('../../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  findStoppedLinkedWorktreeDistro: async () => linked.stoppedDistro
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
  linked.stoppedDistro = 'Ubuntu'
  await prepareUnlessDistroStopped(args, start)
  expect(start).not.toHaveBeenCalled()

  linked.stoppedDistro = null
  await prepareUnlessDistroStopped(args, start)
  expect(start).toHaveBeenCalledOnce()
})
