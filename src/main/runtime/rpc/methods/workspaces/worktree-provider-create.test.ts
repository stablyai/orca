import { expect, it, vi } from 'vitest'
import { WorktreeCreateIdempotencyLedger } from '../../../workspaces/creation/worktree-create-idempotency'
import type { RpcContext } from '../../core'
import { createProviderWorktreeFromRpc } from './worktree-provider-create'

it('aborts a hung provider and replays its deadline outcome without creating again', async () => {
  vi.useFakeTimers()
  const ledger = new WorktreeCreateIdempotencyLedger()
  try {
    const create = vi.fn((_repo, _params, _signal: AbortSignal) => new Promise<never>(() => {}))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this RPC only reads the local caller and the two runtime methods below.
    const context = {
      caller: { kind: 'local-cli' },
      runtime: {
        dedupeWorktreeCreate: ledger.run.bind(ledger),
        createManagedProviderWorkspace: create
      }
    } as unknown as RpcContext
    const target = { kind: 'recipe', id: 'guest' } as const
    const params = { name: 'guest', repo: 'id:repo', target, clientMutationId: 'original' }
    const caller = new AbortController()
    let disconnected: unknown
    void createProviderWorktreeFromRpc(params, target, { ...context, signal: caller.signal }).catch(
      (error: unknown) => {
        disconnected = error
      }
    )
    const replay = createProviderWorktreeFromRpc(
      { ...params, clientMutationReplayOnly: true },
      target,
      context
    ).catch((error: unknown) => error)
    caller.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(disconnected).toMatchObject({ name: 'AbortError' })
    expect(create.mock.calls[0]?.[2]?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(49 * 60 * 60_000)
    const outcome = await replay
    expect(outcome).toMatchObject({
      code: 'host_create_failed',
      data: { requestId: 'original', worktreeCreateOutcome: 'unknown' }
    })
    expect(create.mock.calls[0]?.[2]?.aborted).toBe(true)
    await expect(
      createProviderWorktreeFromRpc({ ...params, clientMutationReplayOnly: true }, target, context)
    ).rejects.toBe(outcome)
    expect(create).toHaveBeenCalledTimes(1)
  } finally {
    ledger.dispose()
    vi.useRealTimers()
  }
})
