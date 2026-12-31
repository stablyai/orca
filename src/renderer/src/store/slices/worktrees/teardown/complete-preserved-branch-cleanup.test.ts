import { expect, it, vi } from 'vitest'
import { completePreservedBranchCleanup } from './complete-preserved-branch-cleanup'

const { toastWarning } = vi.hoisted(() => ({ toastWarning: vi.fn() }))
vi.mock('sonner', () => ({ toast: { warning: toastWarning, dismiss: vi.fn() } }))

it('never auto-deletes the branch holding a detached workspace commits', async () => {
  const forceDeletePreservedBranch = vi.fn(async () => ({ ok: true }))
  const get = vi.fn(() => ({
    settings: { alwaysForceDeletePreservedBranches: true },
    forceDeletePreservedBranch,
    updateSettingsOrThrow: vi.fn()
  }))
  const complete = (reason?: 'detached-commits') =>
    completePreservedBranchCleanup({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the cleanup reads only these store fields.
      get: get as never,
      worktreeId: 'repo::/w',
      removalResult: { preservedBranch: { branchName: 'b', head: 'abc1234', reason } },
      worktreeBeforeRemoval: undefined,
      branchCleanupOptions: {},
      suppressToast: false
    })

  await expect(complete('detached-commits')).resolves.toBe(false)
  expect(forceDeletePreservedBranch).not.toHaveBeenCalled()
  const [title, options] = toastWarning.mock.lastCall ?? []
  expect(title).toBe('Worktree deleted, commits saved')
  expect(options.description.props.onAlwaysForceDelete).toBeUndefined()

  await expect(complete()).resolves.toBe(true)
  expect(forceDeletePreservedBranch).toHaveBeenCalledTimes(1)
})
