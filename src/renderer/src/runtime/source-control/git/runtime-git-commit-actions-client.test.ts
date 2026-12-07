import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cherryPickRuntimeGit,
  revertRuntimeGit,
  sequencerAbortRuntimeGit,
  sequencerContinueRuntimeGit
} from './runtime-git-commit-actions-client'
import type { RuntimeGitContext } from './runtime-git-client-context'

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))

const SLOW_HOOK_MS = 35_000

const remoteContext: RuntimeGitContext = {
  target: { kind: 'environment', environmentId: 'env-1' },
  worktreeId: 'wt-1',
  worktreePath: '/repo'
}

describe('runtime git commit actions client deadlines', () => {
  beforeEach(() => {
    mocks.rpc.mockReset()
    mocks.rpc.mockResolvedValue({ outcome: 'landed' })
  })

  it.each([
    ['git.cherryPick', () => cherryPickRuntimeGit(remoteContext, 'abc123')],
    ['git.revert', () => revertRuntimeGit(remoteContext, 'abc123')],
    ['git.sequencerContinue', () => sequencerContinueRuntimeGit(remoteContext, 'cherry-pick')]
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

  it('keeps the short deadline for git.sequencerAbort, which runs no commit hook', async () => {
    await sequencerAbortRuntimeGit(remoteContext, 'revert')

    expect(mocks.rpc.mock.calls[0][3].timeoutMs).toBe(30_000)
  })
})
