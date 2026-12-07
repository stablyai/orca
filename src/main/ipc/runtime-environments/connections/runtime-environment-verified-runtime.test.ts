import { describe, expect, it } from 'vitest'
import {
  observeSharedControlStatusResponse,
  resolveVerifiedSharedControlRuntime,
  type VerifiableSharedControlConnection
} from './runtime-environment-verified-runtime'

function createFakeSharedControl(): {
  connection: VerifiableSharedControlConnection
  setGeneration: (gen: number) => void
  setReady: (ready: boolean) => void
} {
  let generation = 1
  let ready = true
  let probeSequence = 0
  const connection: VerifiableSharedControlConnection = {
    isReady: () => ready,
    socketGeneration: { peek: () => generation },
    request: async (_method, _params, _timeoutMs, _envelope, _signal, send) => {
      send.beforeSend?.()
      probeSequence += 1
      const runtimeId = `rt-${generation}-${probeSequence}`
      return {
        id: String(probeSequence),
        ok: true as const,
        result: { runtimeId },
        _meta: { runtimeId }
      }
    }
  }
  return {
    connection,
    setGeneration: (gen) => {
      generation = gen
    },
    setReady: (next) => {
      ready = next
    }
  }
}

describe('resolveVerifiedSharedControlRuntime', () => {
  it('reuses verified identity within a live socketGeneration and re-verifies on reconnect or not-ready', async () => {
    const fake = createFakeSharedControl()
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 1, runtimeId: 'rt-1-1' })
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 1, runtimeId: 'rt-1-1' })

    // Reconnect bumps generation -> cached identity is stale and must be re-verified.
    fake.setGeneration(2)
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 2, runtimeId: 'rt-2-2' })

    // Non-ready socket must neither trust nor populate the cache.
    fake.setReady(false)
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 2, runtimeId: 'rt-2-3' })
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 2, runtimeId: 'rt-2-4' })
  })

  it('primes the cache from live status.get responses and ignores stale socket generations', async () => {
    const fake = createFakeSharedControl()
    await observeSharedControlStatusResponse(
      fake.connection,
      () => 1,
      Promise.resolve({
        id: '1',
        ok: true,
        result: { runtimeId: 'rt-primed' },
        _meta: { runtimeId: 'rt-primed' }
      })
    )
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 1, runtimeId: 'rt-primed' })

    // A response captured on an older generation must not overwrite the current generation's entry.
    fake.setGeneration(2)
    await observeSharedControlStatusResponse(
      fake.connection,
      () => 1,
      Promise.resolve({
        id: '2',
        ok: true,
        result: { runtimeId: 'rt-stale' },
        _meta: { runtimeId: 'rt-stale' }
      })
    )
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 2, runtimeId: 'rt-2-1' })
  })
})
