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
      directUnavailable: false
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

describe('MobileRelayDirectGraceTimer cold-start race', () => {
  afterEach(() => vi.useRealTimers())

  it('reconciles an armed cold-start timer immediately when path memory resolves false or fails', async () => {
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

      resolveRead(false)
      await loading
      await vi.advanceTimersByTimeAsync(0)
      expect(dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      timer.stop()
    }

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
  })

  it('preserves the remaining 2.5 s direct grace window when cold-start path memory resolves true', async () => {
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

      await vi.advanceTimersByTimeAsync(400)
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

  it('races immediately when armed without an in-flight path read and ignores stale or disarmed resolutions', async () => {
    vi.useFakeTimers()
    const direct = createTimer()
    try {
      direct.timer.arm()
      await vi.advanceTimersByTimeAsync(0)
      expect(direct.dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      direct.timer.stop()
    }

    const resolvers: ((value: boolean) => void)[] = []
    const disarmed = createTimer({
      lastGoodPathWasDirectHere: () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
        })
    })
    try {
      const first = disarmed.timer.loadLastGoodPath()
      disarmed.timer.arm()
      disarmed.timer.clear()
      resolvers[0](false)
      await first
      await vi.advanceTimersByTimeAsync(3_000)
      expect(disarmed.dialRelay).not.toHaveBeenCalled()

      // Network change starts generation 2; stale generation 1 cannot override it.
      const second = disarmed.timer.refreshLastGoodPath()
      const third = disarmed.timer.refreshLastGoodPath()
      disarmed.timer.arm()
      resolvers[2](true)
      resolvers[1](false)
      await Promise.all([second, third])

      await vi.advanceTimersByTimeAsync(2_499)
      expect(disarmed.dialRelay).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(disarmed.dialRelay).toHaveBeenCalledTimes(1)
    } finally {
      disarmed.timer.stop()
    }
  })
})
