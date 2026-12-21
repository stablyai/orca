import { describe, expect, it, vi } from 'vitest'
import {
  CALM_STATUS_IDLE,
  CALM_STATUS_REVEAL_DELAY_MS
} from '../../../../src/shared/remote-runtime/connection-status/calm-status-reveal'
import { stepCalmConnectionState } from './calm-connection-state'
import {
  getLastBackgroundResumeAt,
  isAppInBackground,
  recordSocketDeadlineAppState,
  subscribeAppBackgroundState
} from './socket-deadline-clock'

describe('stepCalmConnectionState background handling', () => {
  it('does not exhaust the calm reveal window during background suspension before foreground return', () => {
    const lastConnectedAt = 1_000
    // Relay suspends at t=31s while the app is in the background.
    const inBackground = stepCalmConnectionState(CALM_STATUS_IDLE, {
      state: 'disconnected',
      lastConnectedAt,
      now: 31_000,
      background: true
    })
    expect(inBackground.presented).toBe('connected')
    expect(inBackground.recheckInMs).toBeNull()

    // User switches back 20s later; recovery starts fresh with the full calm window.
    const resumedAt = 51_000
    const onReturn = stepCalmConnectionState(inBackground.next, {
      state: 'connecting',
      lastConnectedAt,
      now: resumedAt,
      since: lastConnectedAt,
      background: false,
      resumedAt
    })
    expect(onReturn.presented).toBe('connected')
    expect(onReturn.recheckInMs).toBe(CALM_STATUS_REVEAL_DELAY_MS)

    // Reconnect completes 400ms after foreground return -> never flashes disconnected.
    const reconnected = stepCalmConnectionState(onReturn.next, {
      state: 'connected',
      lastConnectedAt: resumedAt + 400,
      now: resumedAt + 400,
      background: false,
      resumedAt
    })
    expect(reconnected.presented).toBe('connected')

    // If recovery fails past the foreground calm window, the outage reveals normally.
    const stillDown = stepCalmConnectionState(onReturn.next, {
      state: 'reconnecting',
      lastConnectedAt,
      now: resumedAt + CALM_STATUS_REVEAL_DELAY_MS,
      background: false,
      resumedAt
    })
    expect(stillDown.presented).toBe('reconnecting')
  })

  it('still reveals auth-failed immediately regardless of background state', () => {
    const step = stepCalmConnectionState(CALM_STATUS_IDLE, {
      state: 'auth-failed',
      lastConnectedAt: 1_000,
      now: 2_000,
      background: true
    })
    expect(step.presented).toBe('auth-failed')
  })

  it('preserves an already-visible outage across a brief background switch', () => {
    const lastConnectedAt = 1_000
    const firstDown = stepCalmConnectionState(CALM_STATUS_IDLE, {
      state: 'reconnecting',
      lastConnectedAt,
      now: 2_000,
      background: false
    })
    const visibleOutage = stepCalmConnectionState(firstDown.next, {
      state: 'reconnecting',
      lastConnectedAt,
      now: 2_000 + CALM_STATUS_REVEAL_DELAY_MS,
      background: false
    })
    expect(visibleOutage.presented).toBe('reconnecting')

    const whileBackgrounded = stepCalmConnectionState(visibleOutage.next, {
      state: 'reconnecting',
      lastConnectedAt,
      now: 10_000,
      background: true
    })
    expect(whileBackgrounded.presented).toBe('reconnecting')

    const afterReturn = stepCalmConnectionState(whileBackgrounded.next, {
      state: 'reconnecting',
      lastConnectedAt,
      now: 12_000,
      background: false,
      resumedAt: 12_000
    })
    expect(afterReturn.presented).toBe('reconnecting')
  })

  it('keeps background state across iOS background -> inactive -> active until active records resume', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const wakes = vi.fn()
    const unsubscribe = subscribeAppBackgroundState(wakes)
    try {
      recordSocketDeadlineAppState('active')
      wakes.mockClear()
      const resumeBefore = getLastBackgroundResumeAt()

      // Foreground inactive (e.g. Control Center) does not enter background or record resume.
      recordSocketDeadlineAppState('inactive')
      expect(isAppInBackground()).toBe(false)
      recordSocketDeadlineAppState('active')
      expect(getLastBackgroundResumeAt()).toBe(resumeBefore)
      expect(wakes).not.toHaveBeenCalled()

      // Leaving the app on iOS: inactive -> background.
      recordSocketDeadlineAppState('inactive')
      recordSocketDeadlineAppState('background')
      expect(isAppInBackground()).toBe(true)
      expect(wakes).toHaveBeenCalledTimes(1)

      // Returning on iOS: background -> inactive -> active.
      vi.advanceTimersByTime(60_000)
      recordSocketDeadlineAppState('inactive')
      expect(isAppInBackground()).toBe(true)
      expect(getLastBackgroundResumeAt()).toBe(resumeBefore)
      expect(wakes).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(500)
      recordSocketDeadlineAppState('active')
      expect(isAppInBackground()).toBe(false)
      expect(getLastBackgroundResumeAt()).toBe(70_500)
      expect(wakes).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribe()
      recordSocketDeadlineAppState('active')
      vi.useRealTimers()
    }
  })
})
