import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeCreateRequest } from './worktree-create-payload'
import { runCreateAttempt } from './worktree-create-attempt'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

const ports = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: ports.callRuntimeRpc }))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: vi.fn(async () => false),
  runtimeEnvironmentCapabilityProof: vi.fn(async () => undefined)
}))

afterEach(() => ports.callRuntimeRpc.mockReset())

describe('runCreateAttempt request mismatch retry', () => {
  it('drops the client mutation key on the second runtime create attempt', async () => {
    const request = {
      repoId: 'repo-1',
      name: 'feature-x',
      creationId: 'create-1',
      setupDecision: 'skip'
    } satisfies WorktreeCreateRequest
    ports.callRuntimeRpc
      .mockRejectedValueOnce(
        new RuntimeRpcCallError({
          id: 'worktree.create',
          ok: false,
          error: { code: 'request_mismatch', message: 'The request changed.' }
        })
      )
      .mockResolvedValueOnce({})

    await runCreateAttempt(
      request,
      { name: 'feature-x' },
      { kind: 'environment', environmentId: 'environment-1' }
    )

    expect(ports.callRuntimeRpc).toHaveBeenCalledTimes(2)
    expect(ports.callRuntimeRpc.mock.calls[0]?.[2]).toMatchObject({ clientMutationId: 'create-1' })
    expect(ports.callRuntimeRpc.mock.calls[1]?.[2]).not.toHaveProperty('clientMutationId')
  })
})
