import { mocks } from './launch-work-item-direct-test-fixture'
import { describe, expect, it, vi } from 'vitest'

const { launchWorkItemDirect } = await import('./launch-work-item-direct')

const args = {
  repoId: 'repo-1',
  launchSource: 'task_page' as const,
  openModalFallback: vi.fn(),
  item: {
    type: 'issue' as const,
    number: 42,
    title: 'Fix checks',
    url: 'https://github.com/acme/repo/issues/42'
  }
}

describe('launchWorkItemDirect create failures', () => {
  it("reports the worktree create error without Electron's IPC wrapper", async () => {
    mocks.createWorktree.mockRejectedValue(
      new Error(
        "Error invoking remote method 'worktrees:create': Error: Branch 'feature/fix' already exists."
      )
    )

    await expect(launchWorkItemDirect(args)).resolves.toBe(false)

    expect(mocks.toastError).toHaveBeenLastCalledWith(expect.any(String), {
      description: "Branch 'feature/fix' already exists."
    })
  })

  it('falls back to a generic message for non-Error rejections', async () => {
    mocks.createWorktree.mockRejectedValue('boom')

    await expect(launchWorkItemDirect(args)).resolves.toBe(false)

    expect(mocks.toastError).toHaveBeenLastCalledWith(expect.any(String), {
      description: 'Failed to create workspace.'
    })
  })
})
