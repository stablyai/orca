import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createWorktreeWithNameRetry } from './worktree-create-retry'

afterEach(() => {
  vi.useRealTimers()
})

describe('createWorktreeWithNameRetry', () => {
  it('retains the task when a legacy reply only confirms terminal startup', async () => {
    const result = await createWorktreeWithNameRetry({
      client: {
        ...createFakeRpcClient(),
        sendRequest: async () => ({
          id: 'create',
          ok: true,
          result: {
            worktree: { id: 'repo:one' },
            startupTerminal: { spawned: true, handle: 'terminal-1' }
          }
        })
      },
      baseName: 'one',
      buildParams: (name) => ({ repo: 'id:repo', name }),
      worktreeCreateIdempotency: false,
      agentLaunch: {
        agent: 'aider',
        supported: false,
        prompt: { delivery: 'submit', text: 'Review this' }
      }
    })
    expect(result).toMatchObject({ worktreeId: 'repo:one', promptUnconfirmed: true })
  })

  it('keeps the prompt when a journal receipt omits the committed message id', async () => {
    const result = await createWorktreeWithNameRetry({
      client: {
        ...createFakeRpcClient(),
        sendRequest: async () => ({
          id: 'launch',
          ok: true,
          result: { worktreeId: 'repo:one', prompt: { delivery: 'submit', outcome: 'journaled' } }
        })
      },
      baseName: 'one',
      buildParams: (name) => ({ repo: 'id:repo', name }),
      worktreeCreateIdempotency: false,
      agentLaunch: {
        agent: 'codex',
        supported: { replay: false },
        prompt: { delivery: 'submit', text: 'Review this' }
      }
    })
    expect(result).toMatchObject({ worktreeId: 'repo:one', promptUnconfirmed: true })
  })

  it('reports a possible create when a successful reply lacks a routable workspace', async () => {
    const result = await createWorktreeWithNameRetry({
      client: {
        ...createFakeRpcClient(),
        sendRequest: async () => ({ id: 'create', ok: true, result: { worktree: {} } })
      },
      baseName: 'one',
      buildParams: (name) => ({ repo: 'id:repo', name }),
      worktreeCreateIdempotency: false
    })
    expect(result).toMatchObject({ outcomeUnknown: true })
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

  it('gives the next name its own mutation id when the host refuses a taken name', async () => {
    const sent: unknown[] = []
    let minted = 0
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (_method, params) => {
        sent.push(params)
        return sent.length === 1
          ? {
              id: 'rpc-1',
              ok: false,
              error: { code: 'runtime_error', message: 'Branch "feature" already exists locally.' }
            }
          : { id: 'rpc-2', ok: true, result: { worktree: { id: 'repo-1::/feature-2' } } }
      }
    }

    const result = await createWorktreeWithNameRetry({
      client,
      baseName: 'feature',
      buildParams: (name) => ({ repo: 'id:repo-1', name }),
      worktreeCreateIdempotency: { dedupeTtlMs: 60_000, replayOnly: true },
      mintMutationId: () => `mutation-${(minted += 1)}`
    })

    expect(sent).toEqual([
      { repo: 'id:repo-1', name: 'feature', clientMutationId: 'mutation-1' },
      { repo: 'id:repo-1', name: 'feature-2', clientMutationId: 'mutation-2' }
    ])
    expect(result).toEqual({ worktreeId: 'repo-1::/feature-2', name: 'feature-2' })
  })

  it('sends the saved start id, so a create repeated after the app was closed is the same one', async () => {
    const sent: unknown[] = []
    await createWorktreeWithNameRetry({
      client: {
        ...createFakeRpcClient(),
        sendRequest: async (_method, params) => {
          sent.push(params)
          return { id: 'launch', ok: true, result: { worktreeId: 'repo:one' } }
        }
      },
      baseName: 'one',
      buildParams: (name) => ({ repo: 'id:repo', name }),
      worktreeCreateIdempotency: { dedupeTtlMs: 60_000 },
      agentLaunch: {
        agent: 'codex',
        supported: { replay: true },
        prompt: { delivery: 'submit', text: 'Review this' }
      },
      startId: 'start-1'
    })
    expect(JSON.stringify(sent[0])).toContain('"operationId":"start-1"')
    expect(JSON.stringify(sent[0])).toContain('worktree-create:start-1')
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
})
