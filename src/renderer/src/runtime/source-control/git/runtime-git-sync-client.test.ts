import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commitRuntimeGit, completeRuntimeGitMerge } from './runtime-git-sync-client'
import type { RuntimeGitContext } from './runtime-git-client-context'

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))

const SLOW_HOOK_MS = 35_000

const remoteContext: RuntimeGitContext = {
  target: { kind: 'environment', environmentId: 'env-1' },
  worktreeId: 'wt-1',
  worktreePath: '/repo'
}

describe('runtime git sync client hook deadlines', () => {
  beforeEach(() => {
    mocks.rpc.mockReset()
    mocks.rpc.mockResolvedValue({ success: true })
  })

  it.each([
    ['git.commit', () => commitRuntimeGit(remoteContext, 'message')],
    ['git.completeMerge', () => completeRuntimeGitMerge(remoteContext)]
  ])('waits longer than a slow hook for %s', async (method, run) => {
    await run()

    expect(mocks.rpc).toHaveBeenCalledWith(
      remoteContext.target,
      method,
      expect.anything(),
      expect.objectContaining({ timeoutMs: expect.any(Number) })
    )
    expect(mocks.rpc.mock.calls[0][3].timeoutMs).toBeGreaterThan(SLOW_HOOK_MS)
  })
})
