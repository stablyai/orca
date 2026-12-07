import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pushRuntimeGit } from './runtime-git-sync-client'
import type { RuntimeGitContext } from './runtime-git-client-context'

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))

const context: RuntimeGitContext = {
  target: { kind: 'environment', environmentId: 'env-1' },
  worktreeId: 'repo::/work/tree',
  worktreePath: '/work/tree'
}

describe('remote git push deadline', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.rpc.mockResolvedValue(undefined)
  })

  it('waits longer than the 30s default for a slow pre-push hook or upload', async () => {
    await pushRuntimeGit(context, { publish: true })

    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    const [, method, , options] = mocks.rpc.mock.calls[0]
    expect(method).toBe('git.push')
    expect(options.timeoutMs).toBeGreaterThan(35_000)
    expect(Number.isFinite(options.timeoutMs)).toBe(true)
  })
})
