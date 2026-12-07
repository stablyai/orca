import { describe, expect, it } from 'vitest'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  resolveVerifiedSharedRuntimeSocket,
  type VerifiedSharedControlSocket
} from './runtime-environment-verified-runtime'

function createFakeSharedControl(initial: {
  generation: number
  ready: boolean
  runtimeId: string
}) {
  const state = { ...initial, statusCalls: 0 }
  const shared: VerifiedSharedControlSocket = {
    isReady: () => state.ready,
    socketGeneration: {
      peek: () => state.generation
    },
    request: async <TResult>(
      method: string,
      _params: unknown,
      _timeoutMs: number,
      _envelope: undefined,
      _signal: AbortSignal | undefined,
      options?: { beforeSend?: () => void }
    ): Promise<RuntimeRpcResponse<TResult>> => {
      expect(method).toBe('status.get')
      state.statusCalls += 1
      options?.beforeSend?.()
      const payload = { runtimeId: state.runtimeId }
      return {
        id: 'req-1',
        ok: true,
        _meta: { runtimeId: state.runtimeId },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double only serves `status.get` whose TResult is RuntimeStatus.
        result: payload as unknown as TResult
      }
    }
  }
  return { state, shared }
}

describe('resolveVerifiedSharedRuntimeSocket', () => {
  it('verifies runtimeId once per live socketGeneration and re-verifies after reconnect', async () => {
    const { state, shared } = createFakeSharedControl({
      generation: 1,
      ready: true,
      runtimeId: 'runtime-a'
    })
    const call = { timeoutMs: 5_000 }

    expect(await resolveVerifiedSharedRuntimeSocket(shared, call, 'runtime-a')).toBe(1)
    expect(await resolveVerifiedSharedRuntimeSocket(shared, call, 'runtime-a')).toBe(1)
    expect(await resolveVerifiedSharedRuntimeSocket(shared, call, 'runtime-other')).toBeNull()
    expect(state.statusCalls).toBe(1)

    // After reconnect, socketGeneration advances and the new server process is verified fresh.
    state.generation = 2
    state.runtimeId = 'runtime-b'
    expect(await resolveVerifiedSharedRuntimeSocket(shared, call, 'runtime-a')).toBeNull()
    expect(state.statusCalls).toBe(2)

    expect(await resolveVerifiedSharedRuntimeSocket(shared, call, 'runtime-b')).toBe(2)
    expect(state.statusCalls).toBe(2)
  })

  it('does not trust a cached verification when the socket is no longer ready', async () => {
    const { state, shared } = createFakeSharedControl({
      generation: 1,
      ready: true,
      runtimeId: 'runtime-a'
    })
    const call = { timeoutMs: 5_000 }

    expect(await resolveVerifiedSharedRuntimeSocket(shared, call, 'runtime-a')).toBe(1)
    expect(state.statusCalls).toBe(1)

    state.ready = false
    expect(await resolveVerifiedSharedRuntimeSocket(shared, call, 'runtime-a')).toBe(1)
    expect(state.statusCalls).toBe(2)
  })

  it('coalesces concurrent verification requests, isolates caller cancellation, and retries after failure', async () => {
    let statusCalls = 0
    let resolveFirst!: (response: RuntimeRpcResponse<{ runtimeId: string }>) => void
    let rejectSecond!: (error: Error) => void
    const shared: VerifiedSharedControlSocket = {
      isReady: () => true,
      socketGeneration: { peek: () => 5 },
      request: <TResult>(
        _method: string,
        _params: unknown,
        _timeoutMs: number,
        _envelope: undefined,
        _signal: AbortSignal | undefined,
        options?: { beforeSend?: () => void }
      ): Promise<RuntimeRpcResponse<TResult>> => {
        statusCalls += 1
        options?.beforeSend?.()
        if (statusCalls === 1) {
          return new Promise((resolve) => {
            resolveFirst = (value) =>
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double only serves `status.get` whose TResult is RuntimeStatus.
              resolve(value as unknown as RuntimeRpcResponse<TResult>)
          })
        }
        return new Promise((_resolve, reject) => {
          rejectSecond = reject
        })
      }
    }

    const abort1 = new AbortController()
    const p1 = resolveVerifiedSharedRuntimeSocket(
      shared,
      { timeoutMs: 5_000, signal: abort1.signal },
      'runtime-a'
    )
    const p2 = resolveVerifiedSharedRuntimeSocket(shared, { timeoutMs: 5_000 }, 'runtime-a')
    const p3 = resolveVerifiedSharedRuntimeSocket(shared, { timeoutMs: 5_000 }, 'runtime-a')
    expect(statusCalls).toBe(1)

    // Canceling caller 1 rejects only caller 1 while callers 2 and 3 still share the in-flight probe.
    abort1.abort(new Error('caller-1 canceled'))
    await expect(p1).rejects.toThrow('caller-1 canceled')

    resolveFirst({
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'runtime-a' },
      result: { runtimeId: 'runtime-a' }
    })
    expect(await Promise.all([p2, p3])).toEqual([5, 5])
    expect(statusCalls).toBe(1)

    // A failed in-flight verification cleans up so a subsequent caller can retry on a fresh socket.
    let generation = 6
    const failingShared: VerifiedSharedControlSocket = {
      isReady: () => true,
      socketGeneration: { peek: () => generation },
      request: <TResult>(
        _method: string,
        _params: unknown,
        _timeoutMs: number,
        _envelope: undefined,
        _signal: AbortSignal | undefined,
        options?: { beforeSend?: () => void }
      ): Promise<RuntimeRpcResponse<TResult>> => {
        statusCalls += 1
        options?.beforeSend?.()
        if (statusCalls === 2) {
          return new Promise((_resolve, reject) => {
            rejectSecond = reject
          })
        }
        const payload = { runtimeId: 'runtime-c' }
        return Promise.resolve({
          id: 'req-3',
          ok: true,
          _meta: { runtimeId: 'runtime-c' },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double only serves `status.get` whose TResult is RuntimeStatus.
          result: payload as unknown as TResult
        })
      }
    }
    const failed = resolveVerifiedSharedRuntimeSocket(
      failingShared,
      { timeoutMs: 5_000 },
      'runtime-c'
    )
    rejectSecond(new Error('transient timeout'))
    await expect(failed).rejects.toThrow('transient timeout')
    expect(
      await resolveVerifiedSharedRuntimeSocket(failingShared, { timeoutMs: 5_000 }, 'runtime-c')
    ).toBe(generation)
    expect(statusCalls).toBe(3)
  })
})
