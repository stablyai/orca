import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { LogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
} from '../../../../src/shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { readNewWorktreeRuntimeCapabilities } from './worktree-create-capability'
import { createWorktreeWithNameRetry } from './worktree-create-retry'

afterEach(() => {
  vi.useRealTimers()
})

describe('createWorktreeWithNameRetry', () => {
  it('localizes a full host ledger on a replayed resend without trying another name', async () => {
    const replies: (RpcResponse | Error)[] = [
      new LogicalClientCutoverError(),
      {
        id: 'rpc-1',
        ok: false,
        error: {
          code: 'mutation_ledger_full',
          message:
            'Too many worktree creations are still in progress or within their retry retention window; retry shortly.',
          data: { effectsApplied: false }
        }
      }
    ]
    const sent: unknown[] = []
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (_method, params) => {
        sent.push(params)
        const reply = replies.shift()
        if (!reply || reply instanceof Error) {
          throw reply ?? new Error('unexpected send')
        }
        return reply
      }
    }

    const result = await createWorktreeWithNameRetry({
      client,
      baseName: 'feature',
      buildParams: (name) => ({ repo: 'id:repo-1', name }),
      worktreeCreateIdempotency: { dedupeTtlMs: 60_000 },
      mintMutationId: () => 'mutation-1'
    })

    expect(result).toEqual({ error: 'This host is busy — try again shortly.', replayed: true })
    // The interrupted send and its single refused resend, both for the same name.
    expect(sent).toEqual([
      { repo: 'id:repo-1', name: 'feature', clientMutationId: 'mutation-1' },
      { repo: 'id:repo-1', name: 'feature', clientMutationId: 'mutation-1' }
    ])
  })

  it('sends clientMutationReplayOnly on ambiguous delivery retries when supported', async () => {
    let state: ReturnType<RpcClient['getState']> = 'connected'
    const listeners = new Set<(next: ReturnType<RpcClient['getState']>) => void>()
    const setState = (next: ReturnType<RpcClient['getState']>): void => {
      state = next
      for (const listener of listeners) {
        listener(next)
      }
    }
    const sent: unknown[] = []
    let attempt = 0
    const client: RpcClient = {
      ...createFakeRpcClient(),
      getState: () => state,
      onStateChange: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      sendRequest: async (_method, params) => {
        sent.push(params)
        attempt += 1
        if (attempt === 1) {
          setState('disconnected')
          setTimeout(() => setState('connected'), 0)
          throw markRpcDeliveryUnknown(new Error('Connection lost'))
        }
        return {
          id: 'rpc-2',
          ok: false,
          error: {
            code: 'retry_not_replayable',
            message: 'Worktree create request mutation-1 is no longer in this host ledger.'
          }
        }
      }
    }

    const result = await createWorktreeWithNameRetry({
      client,
      baseName: 'feature',
      buildParams: (name) => ({ repo: 'id:repo-1', name }),
      worktreeCreateIdempotency: { dedupeTtlMs: 60_000, replayOnly: true },
      mintMutationId: () => 'mutation-1'
    })

    expect(result).toEqual({
      error: 'This workspace may have been created. Check your workspaces before creating another.',
      replayed: true,
      outcomeUnknown: true
    })
    expect(sent).toEqual([
      { repo: 'id:repo-1', name: 'feature', clientMutationId: 'mutation-1' },
      {
        repo: 'id:repo-1',
        name: 'feature',
        clientMutationId: 'mutation-1',
        clientMutationReplayOnly: true
      }
    ])
  })

  it('sends clientMutationReplayOnly on ambiguous cutover retries when supported', async () => {
    const sent: unknown[] = []
    const ambiguousCause = markRpcDeliveryUnknown(new Error('Socket closed'))
    let attempt = 0
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (_method, params) => {
        sent.push(params)
        attempt += 1
        if (attempt === 1) {
          throw new LogicalClientCutoverError(ambiguousCause)
        }
        return {
          id: 'rpc-2',
          ok: true,
          result: { worktree: { id: 'wt-1', displayName: 'feature' } }
        }
      }
    }

    const result = await createWorktreeWithNameRetry({
      client,
      baseName: 'feature',
      buildParams: (name) => ({ repo: 'id:repo-1', name }),
      worktreeCreateIdempotency: { dedupeTtlMs: 60_000, replayOnly: true },
      mintMutationId: () => 'mutation-1'
    })

    expect(result).toEqual({ worktreeId: 'wt-1', name: 'feature' })
    expect(sent).toEqual([
      { repo: 'id:repo-1', name: 'feature', clientMutationId: 'mutation-1' },
      {
        repo: 'id:repo-1',
        name: 'feature',
        clientMutationId: 'mutation-1',
        clientMutationReplayOnly: true
      }
    ])
  })

  it('anchors the windowed replay deadline on firstSentAt rather than unrelated lastInboundAt', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)

    let state: ReturnType<RpcClient['getState']> = 'connected'
    const sent: unknown[] = []
    const client: RpcClient = {
      ...createFakeRpcClient(),
      getState: () => state,
      // Unrelated inbound traffic 45s after firstSentAt must not stretch the 50s replay window.
      getLastInboundAt: () => 145_000,
      sendRequest: async (_method, params) => {
        sent.push(params)
        vi.advanceTimersByTime(55_000)
        state = 'disconnected'
        throw markRpcDeliveryUnknown(new Error('Connection lost'))
      }
    }

    await expect(
      createWorktreeWithNameRetry({
        client,
        baseName: 'feature',
        buildParams: (name) => ({ repo: 'id:repo-1', name }),
        worktreeCreateIdempotency: { dedupeTtlMs: 60_000, replayOnly: true },
        mintMutationId: () => 'mutation-1'
      })
    ).rejects.toThrow('Connection lost')
    expect(sent).toHaveLength(1)
  })

  it('reads replayOnly capability from host status capabilities', async () => {
    const withReplayOnly: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async () => ({
        id: 'rpc-1',
        ok: true,
        result: {
          capabilities: [
            WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
            WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
          ],
          worktreeCreateIdempotency: { dedupeTtlMs: 60_000 }
        }
      })
    }
    const withoutReplayOnly: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async () => ({
        id: 'rpc-2',
        ok: true,
        result: {
          capabilities: [WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
          worktreeCreateIdempotency: { dedupeTtlMs: 60_000 }
        }
      })
    }

    const capsWith = await readNewWorktreeRuntimeCapabilities(withReplayOnly)
    const capsWithout = await readNewWorktreeRuntimeCapabilities(withoutReplayOnly)

    expect(capsWith?.worktreeCreateIdempotency).toEqual({
      dedupeTtlMs: 60_000,
      replayOnly: true
    })
    expect(capsWithout?.worktreeCreateIdempotency).toEqual({
      dedupeTtlMs: 60_000
    })
  })
})
