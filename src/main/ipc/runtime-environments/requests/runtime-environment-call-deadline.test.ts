import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { callPairedRuntimeEnvironment } from './runtime-environment-transport-routing'
import { runtimeCallQueuePool } from './runtime-environment-call-queue'

const fixture = vi.hoisted(() => ({
  environment: {
    id: 'deadline-host',
    name: 'Deadline host',
    createdAt: 1,
    updatedAt: 1,
    pairingRevision: 1,
    lastUsedAt: null,
    runtimeId: 'runtime-one',
    endpoints: [
      {
        id: 'ws',
        kind: 'websocket' as const,
        label: 'WebSocket',
        endpoint: 'ws://127.0.0.1:1',
        deviceToken: 'fixture-token',
        publicKeyB64: 'fixture-key'
      }
    ],
    preferredEndpointId: 'ws'
  },
  preparation: Promise.resolve()
}))

vi.mock(
  '../../../../shared/remote-runtime/host-store/runtime-environment-store',
  async (actual) => ({
    ...(await actual<object>()),
    resolveEnvironment: async () => fixture.environment
  })
)
vi.mock('../managed-orcad/runtime-environment-managed-tunnel', async (actual) => ({
  ...(await actual<object>()),
  prepareManagedRuntimeRequest: async () => {
    await fixture.preparation
    // A changed pairing safely finishes a released preparation without opening a network socket.
    return {
      environment: { ...fixture.environment, pairingRevision: 2 },
      before: fixture.environment,
      wokenPairingRevision: null
    }
  }
}))

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('expires a queued remote call before it receives an execution slot', async () => {
  const gate = Promise.withResolvers<void>()
  const active = Array.from({ length: 8 }, () =>
    runtimeCallQueuePool.enqueue(fixture.environment.id, 'bots.roster', () => gate.promise)
  )
  const outcome = callPairedRuntimeEnvironment(
    '/fixture',
    fixture.environment.id,
    'bots.roster',
    {},
    5,
    0,
    undefined,
    { observeOnly: true }
  ).catch((error: unknown) => error)
  try {
    await vi.advanceTimersByTimeAsync(5)
    expect(await Promise.race([outcome, Promise.resolve(null)])).toMatchObject({
      code: 'runtime_timeout'
    })
  } finally {
    gate.resolve()
    await Promise.all(active)
    await outcome
  }
})

it('releases occupied host slots when request preparation exceeds the deadline', async () => {
  const preparation = Promise.withResolvers<void>()
  fixture.preparation = preparation.promise
  const calls = Array.from({ length: 8 }, () =>
    callPairedRuntimeEnvironment('/fixture', fixture.environment.id, 'bots.roster', {}, 5, 1).catch(
      (error: unknown) => error
    )
  )
  await vi.advanceTimersByTimeAsync(0)
  const following = runtimeCallQueuePool.enqueue(
    fixture.environment.id,
    'bots.roster',
    async () => 'available'
  )
  try {
    await vi.advanceTimersByTimeAsync(5)
    expect(await Promise.race([following, Promise.resolve(null)])).toBe('available')
    expect(await Promise.all(calls)).toEqual(
      Array.from({ length: 8 }, () => expect.objectContaining({ code: 'runtime_timeout' }))
    )
  } finally {
    preparation.resolve()
    await Promise.all(calls)
    await following
  }
})
