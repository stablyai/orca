import { describe, expect, it, vi } from 'vitest'

const { callRuntimeResultMock } = vi.hoisted(() => ({
  callRuntimeResultMock: vi.fn().mockResolvedValue({})
}))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: (...args: unknown[]) => callRuntimeResultMock(...args)
}))

vi.mock('../../runtime/client/web-runtime-session', () => ({
  invalidateRuntimeWorktreeCaches: () => {}
}))

import { createWebWorktreeRemovalCalls } from './web-worktree-removal-calls'

describe('web worktree removal', () => {
  it('asks the host to remove only the registration of a missing checkout, keeping its branch', async () => {
    await createWebWorktreeRemovalCalls().remove({
      worktreeId: 'repo1::/workspaces/gone',
      force: false,
      skipArchive: true,
      registrationOnly: true
    })

    expect(callRuntimeResultMock).toHaveBeenCalledWith(
      'worktree.rm',
      expect.objectContaining({ registrationOnly: true, deleteBranch: false, force: false }),
      expect.any(Number)
    )
  })
})
