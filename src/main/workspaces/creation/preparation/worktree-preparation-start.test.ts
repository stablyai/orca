import { expect, it, vi } from 'vitest'
import type * as WorktreeRecords from '../../../git/worktrees/catalog/worktree-list-from-records'
import type * as PreparationPool from './worktree-create-preparation-pool'
import { startPreparationUnlessDistroStopped } from './worktree-preparation-start'

const mocks = vi.hoisted(() => ({
  startPreparation: vi.fn(async () => {}),
  stoppedDistro: null as string | null
}))

vi.mock('./worktree-create-preparation-pool', async (importOriginal) => ({
  ...(await importOriginal<typeof PreparationPool>()),
  startPreparation: mocks.startPreparation
}))
vi.mock('../../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  findStoppedLinkedWorktreeDistro: async () => mocks.stoppedDistro
}))

it('prepares no checkout while another worktree of the project is in a stopped distro', async () => {
  const args = {
    repoPath: '/repo',
    workspaceRoot: '/workspaces',
    baseBranch: 'main',
    canonicalBase: 'refs/heads/main',
    options: {}
  }
  mocks.stoppedDistro = 'Ubuntu'
  await startPreparationUnlessDistroStopped(args)
  expect(mocks.startPreparation).not.toHaveBeenCalled()

  mocks.stoppedDistro = null
  await startPreparationUnlessDistroStopped(args)
  expect(mocks.startPreparation).toHaveBeenCalledOnce()
})
