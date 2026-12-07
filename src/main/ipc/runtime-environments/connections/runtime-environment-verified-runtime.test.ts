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
})
