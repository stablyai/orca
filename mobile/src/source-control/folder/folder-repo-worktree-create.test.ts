import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
} from '../../../../src/shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  createFolderRepoWorktree,
  isFolderRepoCreateBusy,
  type FolderRepoTarget
} from './folder-repo-worktree-create'

afterEach(() => {
  vi.useRealTimers()
})

describe('createFolderRepoWorktree', () => {
  it('keeps the repository held as maybe-created when a replay-only resend is not replayable', async () => {
    // Faked so the reconnect and the held card's busy window run without real waits.
    vi.useFakeTimers()
    const target: FolderRepoTarget = {
      hostId: 'host-replay-only',
      executionHost: undefined,
      folderWorktreeId: 'folder:replay-only',
      repoId: 'repo-1'
    }
    let state: ReturnType<RpcClient['getState']> = 'connected'
    const listeners = new Set<(next: ReturnType<RpcClient['getState']>) => void>()
    const setState = (next: ReturnType<RpcClient['getState']>): void => {
      state = next
      for (const listener of listeners) {
        listener(next)
      }
    }
    const creates: unknown[] = []
    const client: RpcClient = {
      ...createFakeRpcClient(),
      getState: () => state,
      onStateChange: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      sendRequest: async (method, params) => {
        if (method !== 'worktree.create') {
          return {
            id: 'rpc-status',
            ok: true,
            result: {
              capabilities: [
                WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
                WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
              ],
              worktreeCreateIdempotency: { dedupeTtlMs: 60_000 }
            }
          }
        }
        creates.push(params)
        if (creates.length === 1) {
          setState('disconnected')
          setTimeout(() => setState('connected'), 0)
          throw markRpcDeliveryUnknown(new Error('Connection lost'))
        }
        return {
          id: 'rpc-create-2',
          ok: false,
          error: {
            code: 'retry_not_replayable',
            message: 'Worktree create request is no longer in this host ledger.'
          }
        }
      }
    }

    const pending = createFolderRepoWorktree({ target, client, name: 'feature' })
    await vi.advanceTimersByTimeAsync(1)
    const outcome = await pending

    // A fresh create could be a second worktree, so the card stays held instead of offering one.
    expect(outcome).toEqual({ kind: 'maybe-created' })
    expect(creates).toHaveLength(2)
    expect(creates[1]).toMatchObject({ name: 'feature', clientMutationReplayOnly: true })
    expect(await createFolderRepoWorktree({ target, client, name: 'feature' })).toEqual({
      kind: 'already-running'
    })
    expect(isFolderRepoCreateBusy(target)).toBe(true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(isFolderRepoCreateBusy(target)).toBe(false)
  })
})
