import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectorPollBackoff } from '../connector-cloud/connector-poll-control'
import { ConnectorWakeChannel } from '../connector-cloud/connector-wake-channel'
import { RelayReadinessWaiters } from '../runtime/mobile-cloud-relay/authentication/relay-readiness'
import {
  RelayRetrySchedule,
  RelaySuspendGate
} from '../runtime/mobile-cloud-relay/authentication/relay-retry-schedule'
import { publishSystemResume, publishSystemSuspend } from '../power/system-power-lifecycle'
import { RelayAssignRateGate } from '../runtime/mobile-cloud-relay/director/relay-assign-rate-gate'
import { RetryAfterFloor } from './retry-after-floor'
import { FakeWakeSockets } from '../connector-cloud/fake-wake-socket.test-fixture'

const START = 1_800_000_000_000
const HOUR_MS = 60 * 60_000

const rateLimited = {
  ok: false,
  status: 429,
  error: 'rate_limited',
  retryAfterMs: 60_000
} as const

/** Runs `ms` of real time in steps, as the timers see it. */
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const setClockBack = (ms: number) => vi.setSystemTime(Date.now() - ms)

/** Milliseconds until `done`, up to two hours. */
async function msUntil(done: () => boolean): Promise<number> {
  let ms = 0
  while (!done() && ms < 2 * HOUR_MS) {
    await run(1_000)
    ms += 1_000
  }
  return ms
}

describe('a Retry-After floor when the wall clock is corrected', () => {
  const stopped = new AbortController()
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
  })
  afterEach(() => {
    publishSystemResume()
    vi.useRealTimers()
  })

  it('ends a connector poll wait on time', async () => {
    const backoff = new ConnectorPollBackoff()
    let done = false
    void backoff.wait(rateLimited, () => 0.5, stopped.signal).then(() => (done = true))
    await run(30_000)
    setClockBack(HOUR_MS)
    expect(await msUntil(() => done)).toBe(30_000)

    // A floor that already passed must not come back when the clock is set back later.
    done = false
    setClockBack(HOUR_MS)
    const plain = { ...rateLimited, status: 503, retryAfterMs: null }
    void backoff.wait(plain, () => 0.5, stopped.signal).then(() => (done = true))
    expect(await msUntil(() => done)).toBeLessThan(5_000)
  })

  it('redials a refused wake socket on time after a wake', async () => {
    const sockets = new FakeWakeSockets()
    const channel = new ConnectorWakeChannel({
      token: async () => ({ token: 't' }),
      random: () => 0.5,
      socketFactory: sockets.factory
    })
    channel.offer({ wakeUrl: 'wss://wake.example.test/v1' })
    await run(1)
    sockets.last?.refuse(429, { 'retry-after': '60' })
    await run(30_000)
    setClockBack(HOUR_MS)
    publishSystemSuspend()
    publishSystemResume()
    expect(await msUntil(() => sockets.dialed.length === 2)).toBe(30_000)
    channel.stop()
  })

  it('retries the relay on time after a wake', async () => {
    const schedule = new RelayRetrySchedule(() => 0)
    const retry = vi.fn()
    schedule.schedule(60_000, retry)
    await run(30_000)
    setClockBack(HOUR_MS)
    expect(schedule.retryAt).toBe(Date.now() + 30_000)
    schedule.expediteOnResume()
    expect(await msUntil(() => retry.mock.calls.length > 0)).toBe(30_000)
  })

  it('keeps a readiness wait within its budget when the clock is set back during it', async () => {
    const schedule = new RelayRetrySchedule(() => 0)
    schedule.schedule(60_000, vi.fn())
    const reconcile = Promise.withResolvers<void>()
    let done = false
    void new RelayReadinessWaiters()
      .waitForReady(20_000, false, {
        isDone: () => false,
        latestReconcile: () => reconcile.promise,
        controlRecovery: () => null,
        retryAt: () => schedule.retryAt,
        retrySettled: () => schedule.settled()
      })
      .then(() => (done = true))
    await run(5_000)
    setClockBack(HOUR_MS)
    reconcile.resolve()
    expect(await msUntil(() => done)).toBeLessThanOrEqual(15_000)
  })

  it('runs a relay reconcile refused during sleep on time after a wake', async () => {
    const onWakeReconcile = vi.fn()
    const gate = new RelaySuspendGate(new RelayRetrySchedule(() => 0), {
      canResume: () => true,
      getActiveBroker: () => null,
      onWakeReconcile
    })
    publishSystemSuspend()
    gate.deferErrorIfSuspended(60_000)
    await run(30_000)
    setClockBack(HOUR_MS)
    publishSystemResume()
    expect(await msUntil(() => onWakeReconcile.mock.calls.length > 0)).toBe(30_000)
    gate.stop()
  })

  it('lets the relay ask for an assignment once its interval passed, though the clock was set back', async () => {
    const gate = new RelayAssignRateGate()
    await gate.reserve('host')
    await run(10_000)
    setClockBack(HOUR_MS)
    await expect(gate.reserve('host')).resolves.toBeUndefined()
  })

  it('stays passed when the clock that ended it is set back', () => {
    const floor = new RetryAfterFloor()
    floor.set(60_000)
    vi.setSystemTime(Date.now() + 60_000)
    expect(floor.remainingMs()).toBe(0)
    setClockBack(HOUR_MS)
    expect(floor.remainingMs()).toBe(0)
  })

  it('counts time asleep where the monotonic clock and timers stand still', async () => {
    const schedule = new RelayRetrySchedule(() => 0)
    const retry = vi.fn()
    schedule.schedule(60_000, retry)
    vi.setSystemTime(Date.now() + 50_000)
    schedule.expediteOnResume()
    expect(await msUntil(() => retry.mock.calls.length > 0)).toBe(10_000)
  })
})
