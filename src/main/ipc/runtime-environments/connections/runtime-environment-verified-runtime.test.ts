import { describe, expect, it } from 'vitest'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { runtimeEnvironmentConnectionPairingKey } from './runtime-environment-capability-evidence'
import {
  sharedControlConnections,
  sharedControlReachedRuntime,
  type CachedSharedControlConnection
} from './runtime-environment-connection-caches'
import {
  observeSharedControlStatusResponse,
  resolveVerifiedSharedControlRuntime,
  type VerifiableSharedControlConnection
} from './runtime-environment-verified-runtime'

function createFakeSharedControl(initial: {
  generation: number
  ready: boolean
  runtimeId: string
}): {
  connection: VerifiableSharedControlConnection
  setHost: (next: Partial<{ generation: number; ready: boolean; runtimeId: string }>) => void
} {
  let state = { ...initial }
  const connection: VerifiableSharedControlConnection = {
    isReady: () => state.ready,
    socketGeneration: { peek: () => state.generation },
    request: async (_method, _params, _timeoutMs, _envelope, _signal, send) => {
      send.beforeSend?.()
      return {
        id: 'status',
        ok: true as const,
        result: { runtimeId: state.runtimeId },
        _meta: { runtimeId: state.runtimeId }
      }
    }
  }
  return {
    connection,
    setHost: (next) => {
      state = { ...state, ...next }
    }
  }
}

it('trusts a replacement control socket only after it proves the activated runtime', async () => {
  const id = 'managed-server'
  const pairing = pairedRuntimeConnectionFromOffer({
    endpoint: 'ws://localhost:5555',
    deviceToken: 'test-token',
    publicKeyB64: 'test-key'
  })
  const fake = createFakeSharedControl({ generation: 1, ready: true, runtimeId: 'incumbent' })
  expect(sharedControlReachedRuntime(id, pairing, 'candidate')).toBeUndefined()
  sharedControlConnections.set(id, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: identity verification uses only readiness, socket generation, and status.get.
    connection: fake.connection as unknown as CachedSharedControlConnection['connection'],
    pairingKey: runtimeEnvironmentConnectionPairingKey(pairing),
    answeredAt: () => 1
  })
  try {
    await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    expect(sharedControlReachedRuntime(id, pairing, 'candidate')).toBe(false)

    fake.setHost({ generation: 2, runtimeId: 'candidate' })
    expect(sharedControlReachedRuntime(id, pairing, 'candidate')).toBe(false)
    await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    expect(sharedControlReachedRuntime(id, pairing, 'candidate')).toBe(true)
    expect(
      sharedControlReachedRuntime(id, { ...pairing, endpoint: 'ws://localhost:7777' }, 'candidate')
    ).toBe(false)
  } finally {
    sharedControlConnections.delete(id)
  }
})

describe('resolveVerifiedSharedControlRuntime', () => {
  it('returns the new host identity after a socketGeneration bump', async () => {
    const fake = createFakeSharedControl({ generation: 1, ready: true, runtimeId: 'rt-host-a' })
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 1, runtimeId: 'rt-host-a' })

    fake.setHost({ generation: 2, runtimeId: 'rt-host-b' })
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 2, runtimeId: 'rt-host-b' })
  })

  it('does not prime the cache from stale-generation or non-ready status responses', async () => {
    const fake = createFakeSharedControl({ generation: 1, ready: false, runtimeId: 'rt-unready' })
    await observeSharedControlStatusResponse(
      fake.connection,
      () => 1,
      Promise.resolve({
        id: '1',
        ok: true,
        result: { runtimeId: 'rt-unready' },
        _meta: { runtimeId: 'rt-unready' }
      })
    )
    fake.setHost({ ready: true, runtimeId: 'rt-ready' })
    expect(
      await resolveVerifiedSharedControlRuntime(fake.connection, { timeoutMs: 5_000 })
    ).toEqual({ socketGeneration: 1, runtimeId: 'rt-ready' })

    // A late response from generation 1 must not prime or overwrite generation 2.
    fake.setHost({ generation: 2, runtimeId: 'rt-host-b' })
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
    ).toEqual({ socketGeneration: 2, runtimeId: 'rt-host-b' })
  })
})
