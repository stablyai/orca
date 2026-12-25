import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getSystemPowerState,
  isBackgroundRefreshSuspended,
  onSystemResume,
  publishSystemResume,
  SYSTEM_SUSPEND_HEARTBEAT_MS,
  SYSTEM_SUSPEND_LOST_RESUME_MS
} from './system-power-lifecycle'
import { registerSystemResumeBroadcast } from './system-resume-broadcast'

describe('onSystemResume', () => {
  const cleanups: (() => void)[] = []

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    publishSystemResume()
    vi.useRealTimers()
  })

  it('fans out OS resumes through one shared powerMonitor listener without firing on subscribe', () => {
    const powerSource = new EventEmitter()
    cleanups.push(
      registerSystemResumeBroadcast({
        resumeSource: powerSource,
        activitySource: new EventEmitter(),
        getWindows: () => []
      })
    )

    const calls: string[] = []
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    cleanups.push(() => errorSpy.mockRestore())

    const stopFirst = onSystemResume(() => calls.push('first'))
    cleanups.push(stopFirst)
    cleanups.push(
      onSystemResume(() => {
        calls.push('throws')
        throw new Error('boom')
      })
    )
    cleanups.push(onSystemResume(() => calls.push('third')))

    expect(powerSource.listenerCount('resume')).toBe(1)
    expect(calls).toEqual([])

    powerSource.emit('resume')
    expect(calls).toEqual(['first', 'throws', 'third'])

    stopFirst()
    powerSource.emit('resume')
    expect(calls).toEqual(['first', 'throws', 'third', 'throws', 'third'])
  })

  it('recovers main and renderer together after a missed resume, staying suspended across DarkWakes', () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const powerSource = new EventEmitter()
    const notifications: string[] = []
    cleanups.push(
      registerSystemResumeBroadcast({
        resumeSource: powerSource,
        activitySource: new EventEmitter(),
        getWindows: () => [
          {
            isDestroyed: () => false,
            webContents: { send: (channel) => notifications.push(channel) }
          }
        ]
      })
    )
    let resumed = 0
    cleanups.push(onSystemResume(() => resumed++))

    powerSource.emit('suspend')
    expect(getSystemPowerState()).toBe('suspended')
    expect(isBackgroundRefreshSuspended()).toBe(true)

    // Simulate three 15-minute sleeps with brief 5-second DarkWakes: wall clock jumps > 60s each time.
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 15 * 60_000)
      vi.advanceTimersByTime(5_000)
      expect(resumed).toBe(0)
    }

    // Do not call any getter while advancing: proves the 20s heartbeat alone heals after LOST_RESUME_MS.
    vi.advanceTimersByTime(SYSTEM_SUSPEND_LOST_RESUME_MS)
    expect(resumed).toBe(0)
    expect(notifications).toEqual([])

    vi.advanceTimersByTime(SYSTEM_SUSPEND_HEARTBEAT_MS)
    expect(resumed).toBe(1)
    expect(isBackgroundRefreshSuspended()).toBe(false)
    expect(getSystemPowerState()).toBe('awake')
    expect(notifications).toEqual(['system:resumed'])

    powerSource.emit('suspend')
    powerSource.emit('resume')
    expect(notifications).toEqual(['system:resumed', 'system:resumed'])
  })

  it('clears a stuck suspended state on unlock-screen, user-did-become-active, and browser-window-focus without firing when already awake', () => {
    const powerSource = new EventEmitter()
    const appSource = new EventEmitter()
    cleanups.push(
      registerSystemResumeBroadcast({
        resumeSource: powerSource,
        activitySource: appSource,
        getWindows: () => [],
        platform: 'darwin'
      })
    )
    let resumed = 0
    cleanups.push(onSystemResume(() => resumed++))

    // Already awake: activity signals are no-ops.
    powerSource.emit('unlock-screen')
    powerSource.emit('user-did-become-active')
    appSource.emit('browser-window-focus')
    expect(resumed).toBe(0)

    for (const [source, event] of [
      [powerSource, 'unlock-screen'],
      [powerSource, 'user-did-become-active'],
      [appSource, 'browser-window-focus']
    ] as const) {
      powerSource.emit('suspend')
      expect(isBackgroundRefreshSuspended()).toBe(true)
      source.emit(event)
      expect(isBackgroundRefreshSuspended()).toBe(false)
      expect(getSystemPowerState()).toBe('awake')
    }
    expect(resumed).toBe(3)
  })
})
