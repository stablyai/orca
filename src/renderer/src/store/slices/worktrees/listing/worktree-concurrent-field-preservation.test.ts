import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { callRuntimeRpc } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import { persistWorktreeMeta } from '../metadata/worktree-meta-persist'
import { preserveConcurrentManualOrder } from './worktree-concurrent-field-preservation'

vi.mock('../../../../runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn()
}))

describe('preserveConcurrentManualOrder with in-flight remote manualOrder writes', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('keeps optimistic manualOrder across same-snapshot refreshes until the remote write settles', async () => {
    let resolveRpc: (() => void) | null = null
    vi.mocked(callRuntimeRpc).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveRpc = resolve
        })
    )

    const remoteA = makeWorktree({
      id: 'repo::/remote/a',
      repoId: 'repo',
      hostId: 'runtime:remote-1',
      manualOrder: 2500
    })
    const remoteB = makeWorktree({
      id: 'repo::/remote/b',
      repoId: 'repo',
      hostId: 'runtime:remote-1',
      manualOrder: 1500
    })
    // Local rows in worktreesByRepo routinely omit hostId; must still isolate from remote writes.
    const localTwinB = makeWorktree({
      id: 'repo::/remote/b',
      repoId: 'repo',
      manualOrder: 4000
    })

    // Start an in-flight remote manualOrder persistence for remoteB while current === requestStarted.
    const pendingWrite = persistWorktreeMeta(
      { kind: 'environment', environmentId: 'remote-1' },
      remoteB.id,
      { manualOrder: 1500 },
      'runtime:remote-1'
    )

    const currentSnapshot = [remoteA, remoteB, localTwinB]
    const staleRemoteIncoming = [
      { ...remoteA, manualOrder: 2500 },
      { ...remoteB, manualOrder: 500 }
    ]

    const preserved = preserveConcurrentManualOrder(
      staleRemoteIncoming,
      currentSnapshot,
      currentSnapshot,
      (worktree) => worktree.hostId === 'runtime:remote-1'
    )
    expect(preserved.map((worktree) => worktree.manualOrder)).toEqual([2500, 1500])

    // Same worktree id on local (unstamped hostId) is unaffected by the remote pending write.
    const localIncoming = [{ ...localTwinB, manualOrder: 9999 }]
    const preservedLocal = preserveConcurrentManualOrder(
      localIncoming,
      currentSnapshot,
      currentSnapshot,
      (worktree) => worktree.hostId === undefined || worktree.hostId === 'local'
    )
    expect(preservedLocal.map((worktree) => worktree.manualOrder)).toEqual([9999])

    await vi.waitFor(() => expect(resolveRpc).not.toBeNull())
    resolveRpc!()
    await pendingWrite

    // Once persisted, a subsequent refresh accepts the server value.
    const afterSettle = preserveConcurrentManualOrder(
      staleRemoteIncoming,
      currentSnapshot,
      currentSnapshot,
      (worktree) => worktree.hostId === 'runtime:remote-1'
    )
    expect(afterSettle.map((worktree) => worktree.manualOrder)).toEqual([2500, 500])
  })
})
