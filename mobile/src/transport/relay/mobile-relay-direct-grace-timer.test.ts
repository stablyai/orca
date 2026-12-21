import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileRelayDirectGraceTimer } from './mobile-relay-direct-grace-timer'
import {
  FakeLogicalClient,
  dependencies
} from '../connection/mobile-endpoint-supervisor-test-fakes'
import type { ConnectionState } from '../connection/connection-state'

function createTimer(
  options: {
    initialState?: ConnectionState
    lastGoodPathWasDirectHere?: () => Promise<boolean>
    now?: () => number
  } = {}
) {
  const logical = new FakeLogicalClient(options.initialState ?? 'connecting', 'lan')
  const dialRelay = vi.fn()
  const recordGoodPath = vi.fn(async () => {})
  const lastGoodPathWasDirectHere = vi.fn(options.lastGoodPathWasDirectHere ?? (async () => false))
  const timer = new MobileRelayDirectGraceTimer(
    dependencies({
      lastGoodPathWasDirectHere,
      recordGoodPath,
      directUnavailable: false,
      ...(options.now ? { now: options.now } : {})
    }),
    {
      logical,
      directProbe: () => ({ probeNow: vi.fn() }),
      hysteresis: { canProbe: () => true }
    },
    'host-1',
    dialRelay
  )
  return { timer, logical, dialRelay, lastGoodPathWasDirectHere }
}

describe('MobileRelayDirectGraceTimer cold-start and reconciliation invariants', () => {
  afterEach(() => vi.useRealTimers())

  it('reconciles an armed cold-start timer immediately when the path read rejects, while preserving known head start on refresh failure', async () => {
    vi.useFakeTimers()
    let rejectRead: (error: Error) => void = () => {}
    const failed = createTimer({
      lastGoodPathWasDirectHere: () =>
        new Promise<boolean>((_resolve, reject) => {
          rejectRead = reject
        })
    })
    try {
      const loading = failed.timer.loadLastGoodPath()
      failed.timer.arm()

      await vi.advanceTimersByTimeAsync(200)
      expect(failed.dialRelay).not.toHaveBeenCalled()

      rejectRead(new Error('storage unavailable'))
      await loading
      await vi.advanceTimersByTimeAsync(0)
      expect(failed.dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      failed.timer.stop()
    }

    let failRefresh = false
    const knownDirect = createTimer({
      lastGoodPathWasDirectHere: () =>
        failRefresh ? Promise.reject(new Error('transient read error')) : Promise.resolve(true)
    })
    try {
      await knownDirect.timer.loadLastGoodPath()
      failRefresh = true
      await knownDirect.timer.refreshLastGoodPath()
      knownDirect.timer.arm()
      await vi.advanceTimersByTimeAsync(2_499)
      expect(knownDirect.dialRelay).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(knownDirect.dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      knownDirect.timer.stop()
    }
  })

  it('races immediately when armed on cold start without an in-flight read or after a failed read', async () => {
    vi.useFakeTimers()
    const noRead = createTimer()
    try {
      noRead.timer.arm()
      await vi.advanceTimersByTimeAsync(0)
      expect(noRead.dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      noRead.timer.stop()
    }

    const failedBeforeArm = createTimer({
      lastGoodPathWasDirectHere: () => Promise.reject(new Error('storage unavailable'))
    })
    try {
      await failedBeforeArm.timer.loadLastGoodPath()
      failedBeforeArm.timer.arm()
      await vi.advanceTimersByTimeAsync(0)
      expect(failedBeforeArm.dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      failedBeforeArm.timer.stop()
    }
  })

  it('preserves elapsed time from armedAt when reconciling an armed timer to wait for direct', async () => {
    vi.useFakeTimers()
    let nowMs = 1_000
    let resolveRead: (value: boolean) => void = () => {}
    const { timer, dialRelay } = createTimer({
      now: () => nowMs,
      lastGoodPathWasDirectHere: () =>
        new Promise<boolean>((resolve) => {
          resolveRead = resolve
        })
    })
    try {
      timer.arm()
      const loading = timer.loadLastGoodPath()
      nowMs = 1_400
      resolveRead(true)
      await loading

      await vi.advanceTimersByTimeAsync(2_099)
      expect(dialRelay).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      timer.stop()
    }
  })

  it('reconciles a cold-start wait immediately when recordDirectProbe(false) invalidates the in-flight read', async () => {
    vi.useFakeTimers()
    let resolveRead: (value: boolean) => void = () => {}
    const { timer, dialRelay } = createTimer({
      lastGoodPathWasDirectHere: () =>
        new Promise<boolean>((resolve) => {
          resolveRead = resolve
        })
    })
    try {
      const loading = timer.loadLastGoodPath()
      timer.arm()
      await vi.advanceTimersByTimeAsync(200)
      expect(dialRelay).not.toHaveBeenCalled()

      timer.recordDirectProbe(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(dialRelay).toHaveBeenCalledTimes(1)

      // Late resolution of the invalidated read must not override the probe result or double-dial.
      resolveRead(true)
      await loading
      await vi.advanceTimersByTimeAsync(3_000)
      expect(dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      timer.stop()
    }
  })

  it('still dials Relay when a cold-start arm timer holds back a reconnecting session and the path read fails', async () => {
    vi.useFakeTimers()
    let rejectRead: (error: Error) => void = () => {}
    const { timer, logical, dialRelay } = createTimer({
      lastGoodPathWasDirectHere: () =>
        new Promise<boolean>((_resolve, reject) => {
          rejectRead = reject
        })
    })
    try {
      const loading = timer.loadLastGoodPath()
      timer.arm()

      logical.publishState('reconnecting')
      expect(timer.holdsRelayForDirect()).toBe(true)

      rejectRead(new Error('storage unavailable'))
      await loading
      await vi.advanceTimersByTimeAsync(0)
      expect(dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      timer.stop()
    }
  })
})
