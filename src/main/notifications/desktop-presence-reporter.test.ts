import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDesktopPresenceReporter,
  startDesktopPresenceReporter
} from './desktop-presence-reporter'
import type { ReadySharedControlSocket } from '../ipc/runtime-environments/connections/runtime-environment-shared-control-answers'

type RecordedCall = { method: string; params: unknown; timeoutMs: number }

function createMockTarget(
  environmentId: string,
  socket: string,
  respond: () => Promise<unknown> = () => Promise.resolve({ ok: true, result: { recorded: true } })
): { target: ReadySharedControlSocket; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  return {
    calls,
    target: {
      environmentId,
      socket,
      request: (method, params, timeoutMs) => {
        calls.push({ method, params, timeoutMs })
        return respond()
      }
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('desktop-presence-reporter', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each<NodeJS.Platform>(['darwin', 'win32'])(
    'self-heals a wedged lock-screen on %s after the sample grace window once readAway is false',
    async (platform) => {
      let nowMs = 10_000
      let awayState: boolean | undefined = false
      const { target, calls } = createMockTarget('env-1', '1:1')
      const readAway = vi.fn(() => awayState)

      const reporter = createDesktopPresenceReporter({
        platform,
        now: () => nowMs,
        readAway,
        listTargets: () => [target]
      })

      reporter.tick()
      await flushMicrotasks()
      expect(calls).toEqual([
        {
          method: 'notifications.reportDesktopPresence',
          params: { away: false },
          timeoutMs: 10_000
        }
      ])

      // Lock fires; during the 5s grace window the lock latch holds even if readAway() is still false.
      reporter.setLocked(true)
      await flushMicrotasks()
      expect(calls.at(-1)?.params).toEqual({ away: true })

      nowMs += 4_999
      reporter.tick()
      await flushMicrotasks()
      expect(calls).toHaveLength(2)

      // Past the grace window, a still-locked OS keeps away: true.
      awayState = true
      nowMs += 1
      reporter.tick()
      await flushMicrotasks()
      expect(calls).toHaveLength(2)

      // Once unlock-screen was missed and the OS reports active, the latch clears on the next tick.
      awayState = false
      nowMs += 5_000
      reporter.tick()
      await flushMicrotasks()
      expect(calls).toHaveLength(3)
      expect(calls.at(-1)?.params).toEqual({ away: false })
      expect(readAway).toHaveBeenCalledTimes(5)
    }
  )

  it('holds lock-screen on linux while idle stays static or rises and self-heals when idle drops', async () => {
    let nowMs = 20_000
    let awayState: boolean | undefined = false
    let idleSeconds: number | undefined = 12
    const { target, calls } = createMockTarget('env-linux', '1:1')
    const readAway = vi.fn(() => awayState)

    const reporter = createDesktopPresenceReporter({
      platform: 'linux',
      now: () => nowMs,
      readAway,
      readIdleSeconds: () => idleSeconds,
      listTargets: () => [target]
    })

    reporter.setLocked(true)
    await flushMicrotasks()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.params).toEqual({ away: true })

    // Static idle past the grace window must stay away on Linux (where idle state lacks 'locked').
    nowMs += 5_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(1)

    // Rising idle stays away.
    idleSeconds = 20
    nowMs += 5_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(1)

    // Idle dropping while readAway() is still true does not clear the latch.
    awayState = true
    idleSeconds = 1
    nowMs += 5_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(1)

    // Fresh user input (lower idle) with readAway() === false proves the user unlocked.
    awayState = false
    idleSeconds = 2
    nowMs += 5_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(2)
    expect(calls.at(-1)?.params).toEqual({ away: false })
    expect(readAway).toHaveBeenCalledTimes(5)
  })

  it('tracks suspend and lock latches independently', async () => {
    let nowMs = 30_000
    const { target, calls } = createMockTarget('env-latches', '1:1')

    const reporter = createDesktopPresenceReporter({
      platform: 'darwin',
      now: () => nowMs,
      readAway: () => false,
      listTargets: () => [target]
    })

    reporter.setSuspended(true)
    reporter.setLocked(true)
    await flushMicrotasks()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.params).toEqual({ away: true })

    // Resuming within the lock grace window keeps away: true solely because lockedAt is still held.
    nowMs += 2_000
    reporter.setSuspended(false)
    await flushMicrotasks()
    expect(calls).toHaveLength(1)

    // Explicit unlock with active OS reports present immediately.
    reporter.setLocked(false)
    await flushMicrotasks()
    expect(calls).toHaveLength(2)
    expect(calls.at(-1)?.params).toEqual({ away: false })

    // Suspend without lock returns to present immediately on resume.
    nowMs += 1_000
    reporter.setSuspended(true)
    await flushMicrotasks()
    expect(calls.at(-1)?.params).toEqual({ away: true })

    nowMs += 1_000
    reporter.setSuspended(false)
    await flushMicrotasks()
    expect(calls.at(-1)?.params).toEqual({ away: false })
  })

  it('retries transient refusals, unrecorded results, and rejections on the next tick, but holds permanent refusals for keepalive', async () => {
    let nowMs = 40_000
    const responses: (() => Promise<unknown>)[] = [
      () =>
        Promise.resolve({
          ok: false,
          error: { code: 'runtime_unavailable', message: 'updating' }
        }),
      () => Promise.resolve({ ok: true, result: { recorded: false } }),
      () => Promise.reject(new Error('socket closed')),
      () =>
        Promise.resolve({
          ok: false,
          error: { code: 'method_not_found', message: 'unsupported' }
        }),
      () => Promise.resolve({ ok: true, result: { recorded: true } })
    ]
    const { target, calls } = createMockTarget('env-retry', '1:1', () => {
      const next = responses.shift()
      if (!next) {
        return Promise.resolve({ ok: true, result: { recorded: true } })
      }
      return next()
    })

    const reporter = createDesktopPresenceReporter({
      platform: 'darwin',
      now: () => nowMs,
      readAway: () => false,
      listTargets: () => [target]
    })

    // 1. Transient refusal clears sent so the next 5s tick retries.
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(1)

    // 2. Resolved { ok: true, result: { recorded: false } } clears sent and retries at +5s.
    nowMs += 5_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(2)

    // 3. Rejected promise clears sent and retries at +5s.
    nowMs += 5_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(3)

    // 4. Permanent refusal (method_not_found) stays cached through 5s ticks until the 30s keepalive.
    nowMs += 5_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(4)

    nowMs += 25_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(4)

    // At +30s keepalive, it probes again and receives { ok: true, result: { recorded: true } }.
    nowMs += 5_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(5)

    // Accepted report does not re-send before the 30s keepalive.
    nowMs += 5_000
    reporter.tick()
    await flushMicrotasks()
    expect(calls).toHaveLength(5)
  })

  it('ticks immediately on start and ready notifications, and cleans up all subscriptions on stop', async () => {
    vi.useFakeTimers()
    let nowMs = 50_000
    let targets: ReadySharedControlSocket[] = []
    const { target, calls } = createMockTarget('env-ready', '1:1')
    const powerUnsub = vi.fn()
    const readyUnsub = vi.fn()
    const captured: {
      powerHandlers?: {
        onSuspend: () => void
        onResume: () => void
        onLock: () => void
        onUnlock: () => void
      }
      readyCallback?: () => void
    } = {}

    targets = [target]
    const stop = startDesktopPresenceReporter({
      platform: 'darwin',
      now: () => nowMs,
      readAway: () => false,
      listTargets: () => targets,
      subscribePowerEvents: (handlers) => {
        captured.powerHandlers = handlers
        return powerUnsub
      },
      subscribeReady: (onReady) => {
        captured.readyCallback = onReady
        return readyUnsub
      }
    })
    await flushMicrotasks()
    // Immediate tick on start reports without waiting for the 5s interval.
    expect(calls).toHaveLength(1)
    expect(calls[0]?.params).toEqual({ away: false })

    // A second target connects and triggers subscribeReady: reported immediately before 5s elapses.
    const second = createMockTarget('env-ready-2', '2:1')
    targets = [target, second.target]
    captured.readyCallback?.()
    await flushMicrotasks()
    expect(second.calls).toHaveLength(1)
    expect(second.calls[0]?.params).toEqual({ away: false })

    // Power lock/unlock handlers wired through startDesktopPresenceReporter trigger updates.
    captured.powerHandlers?.onLock()
    await flushMicrotasks()
    expect(calls.at(-1)?.params).toEqual({ away: true })

    // Stopping clears the timer and unsubscribes both power and ready listeners.
    stop()
    expect(powerUnsub).toHaveBeenCalledTimes(1)
    expect(readyUnsub).toHaveBeenCalledTimes(1)

    const callsBeforeAdvance = calls.length
    nowMs += 60_000
    vi.advanceTimersByTime(60_000)
    await flushMicrotasks()
    expect(calls).toHaveLength(callsBeforeAdvance)
  })
})
