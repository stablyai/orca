import { describe, expect, it, vi } from 'vitest'
import {
  StructuredSessionTeardownRefusedError,
  STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND
} from '../../../../../../shared/worktree/removal/structured-session-teardown-refusal'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { RuntimeRpcCallError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import type * as RuntimeRpcCallModule from '../../../../runtime/rpc/calls/runtime-rpc-call'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { dispatchWorktreeRemoval } from './dispatch-worktree-removal'

const { callRuntimeRpc, toastError } = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: toastError, warning: vi.fn(), dismiss: vi.fn() } }))

vi.mock('../../../../runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcCallModule>()),
  callRuntimeRpcResponse: callRuntimeRpc
}))

const REPO_ID = 'repo-1'
const WORKTREE_ID = `${REPO_ID}::/tmp/repo-1-feature`

// The listing refresh succeeds and the row is absent: lost-reply recovery would call this a completed delete.
function dispatchAgainstEmptyListing(
  remove: () => Promise<unknown>,
  target: RuntimeClientTarget = { kind: 'local' }
) {
  Object.defineProperty(globalThis, 'window', {
    value: { api: { worktrees: { remove: vi.fn(remove) } } },
    configurable: true,
    writable: true
  })
  const store = createTestStore()
  seedStore(store, {
    repos: [
      { id: REPO_ID, path: '/tmp/repo-1', displayName: 'repo-1', badgeColor: '#000', addedAt: 0 }
    ],
    worktreesByRepo: { [REPO_ID]: [] },
    fetchWorktrees: vi.fn().mockResolvedValue(true)
  })
  return dispatchWorktreeRemoval({
    worktreeId: WORKTREE_ID,
    hostId: 'local',
    force: false,
    skipArchive: true,
    get: store.getState,
    target,
    options: undefined,
    assertCurrent: () => {}
  })
}

const TRIGGERS = ['request timed out', 'connection interrupted', 'remote runtime connection closed']

const ENVIRONMENT: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }

function rpcFailure(message: string, data: unknown): RuntimeRpcCallError {
  return new RuntimeRpcCallError({
    id: 'rpc-1',
    ok: false,
    error: { code: 'runtime_error', message, data }
  })
}

function dispatchRpcFailure(error: RuntimeRpcCallError) {
  callRuntimeRpc.mockRejectedValueOnce(error)
  return dispatchAgainstEmptyListing(async () => ({}), ENVIRONMENT)
}

describe('dispatchWorktreeRemoval reply decoding', () => {
  it("shows the recovery command when the host couldn't save a detached HEAD's commits", async () => {
    const reply = {
      warning: 'recover with git branch <name> abc1234',
      unsavedDetachedHead: 'abc1234'
    }
    await expect(dispatchAgainstEmptyListing(async () => reply)).resolves.toEqual(reply)
    expect(toastError).toHaveBeenCalledWith(
      "Workspace deleted, but its commits weren't saved",
      expect.objectContaining({
        description: expect.stringContaining('git branch <name> abc1234'),
        duration: Infinity
      })
    )
  })

  it('treats a thrown transport timeout as a lost reply (baseline for the cases below)', async () => {
    await expect(
      dispatchAgainstEmptyListing(async () => {
        throw new Error('request timed out')
      })
    ).resolves.toEqual({})
  })

  it('never treats a proven refusal as a lost reply', async () => {
    for (const observation of ['live', 'unverifiable'] as const) {
      for (const trigger of TRIGGERS) {
        const message = `Refusing to remove worktree with running agent sessions: ${trigger}`
        const outcome = dispatchAgainstEmptyListing(async () => ({
          refused: { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation },
          message
        }))
        await expect(outcome).rejects.toBeInstanceOf(StructuredSessionTeardownRefusedError)
        await expect(outcome).rejects.toMatchObject({ message, data: { observation } })
      }
    }
  })

  it('fails a malformed tagged reply with its own message, never as proof or success', async () => {
    const message = 'Refusing to remove worktree with running agent sessions: request timed out'
    for (const refused of [
      null,
      { kind: 'other', observation: 'live' },
      { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation: 'exited' }
    ]) {
      const outcome = dispatchAgainstEmptyListing(async () => ({ refused, message }))
      await expect(outcome).rejects.toThrow(message)
      await expect(outcome).rejects.not.toBeInstanceOf(StructuredSessionTeardownRefusedError)
    }
    await expect(
      dispatchAgainstEmptyListing(async () => ({
        refused: { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation: 'live' },
        message: 42
      }))
    ).rejects.toThrow('The delete did not finish. Try again.')
  })

  it('decodes RPC proof before lost-reply recovery, even when the message reads as a timeout', async () => {
    for (const observation of ['live', 'unverifiable'] as const) {
      const message = 'Refusing to remove worktree with running agent sessions: request timed out'
      const outcome = dispatchRpcFailure(
        rpcFailure(message, { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation })
      )
      await expect(outcome).rejects.toBeInstanceOf(StructuredSessionTeardownRefusedError)
      await expect(outcome).rejects.toMatchObject({ message, data: { observation } })
    }
  })

  it('keeps an RPC failure with malformed proof as the plain RPC error', async () => {
    const message = 'Refusing to remove worktree with running agent sessions'
    for (const data of [
      null,
      { kind: 'other', observation: 'live' },
      { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation: 'exited' }
    ]) {
      const failure = rpcFailure(message, data)
      const outcome = dispatchRpcFailure(failure)
      await expect(outcome).rejects.toBe(failure)
      await expect(outcome).rejects.not.toBeInstanceOf(StructuredSessionTeardownRefusedError)
    }
  })
})
