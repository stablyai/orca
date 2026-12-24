import { describe, expect, it } from 'vitest'
import {
  observeSharedControlStatusResponse,
  resolveVerifiedSharedControlRuntime,
  type VerifiableSharedControlConnection
} from './runtime-environment-verified-runtime'

// Perf contract (#58797): verify shared-control runtime identity once per live socketGeneration
// instead of issuing a status.get round trip before every attachment upload RPC.
describe('resolveVerifiedSharedControlRuntime perf contract', () => {
  it('reuses verified runtime identity within a live socketGeneration and when primed by status.get', async () => {
    let statusProbes = 0
    const connection: VerifiableSharedControlConnection = {
      isReady: () => true,
      socketGeneration: { peek: () => 1 },
      request: async (_method, _params, _timeoutMs, _envelope, _signal, send) => {
        send.beforeSend?.()
        statusProbes += 1
        return {
          id: String(statusProbes),
          ok: true as const,
          result: { runtimeId: 'rt-live' },
          _meta: { runtimeId: 'rt-live' }
        }
      }
    }

    await resolveVerifiedSharedControlRuntime(connection, { timeoutMs: 5_000 })
    await resolveVerifiedSharedControlRuntime(connection, { timeoutMs: 5_000 })
    await resolveVerifiedSharedControlRuntime(connection, { timeoutMs: 5_000 })
    expect(statusProbes).toBe(1)

    let primedProbes = 0
    const primedConnection: VerifiableSharedControlConnection = {
      isReady: () => true,
      socketGeneration: { peek: () => 2 },
      request: async (_method, _params, _timeoutMs, _envelope, _signal, send) => {
        send.beforeSend?.()
        primedProbes += 1
        return {
          id: String(primedProbes),
          ok: true as const,
          result: { runtimeId: 'rt-primed' },
          _meta: { runtimeId: 'rt-primed' }
        }
      }
    }

    await observeSharedControlStatusResponse(
      primedConnection,
      () => 2,
      Promise.resolve({
        id: '1',
        ok: true,
        result: { runtimeId: 'rt-primed' },
        _meta: { runtimeId: 'rt-primed' }
      })
    )
    await resolveVerifiedSharedControlRuntime(primedConnection, { timeoutMs: 5_000 })
    expect(primedProbes).toBe(0)
  })
})
