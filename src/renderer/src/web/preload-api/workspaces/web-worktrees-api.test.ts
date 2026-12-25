import { beforeEach, describe, expect, it, vi } from 'vitest'

const { callRuntimeResultWithOwnerMock } = vi.hoisted(() => ({
  callRuntimeResultWithOwnerMock: vi.fn()
}))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResultWithOwner: (...args: unknown[]) => callRuntimeResultWithOwnerMock(...args),
  callRuntimeResult: vi.fn(),
  withRuntimeWorktreeOwner: vi.fn((worktree) => worktree)
}))

import { createWorktreesApi } from './web-worktrees-api'

beforeEach(() => vi.clearAllMocks())

describe('createWorktreesApi', () => {
  it('keeps the web create reply open for the runtime create budget', async () => {
    callRuntimeResultWithOwnerMock.mockRejectedValueOnce(new Error('offline'))
    const api = createWorktreesApi()

    await expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test only inspects the RPC timeout; request fields are not read before dispatch.
      api.create?.({ repoId: 'repo-1', name: 'feature', baseBranch: 'main' } as never)
    ).rejects.toThrow('offline')

    expect(callRuntimeResultWithOwnerMock.mock.calls[0][0]).toBe('worktree.create')
    expect(callRuntimeResultWithOwnerMock.mock.calls[0][2]).toBe(10 * 60_000)
  })
})
