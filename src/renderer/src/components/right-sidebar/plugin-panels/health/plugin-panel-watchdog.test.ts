import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const park = vi.hoisted(() => ({ visible: true, listeners: new Set<() => void>() }))

vi.mock('@/lib/window-activity/window-park-visibility', () => ({
  getWindowParkVisible: () => park.visible,
  subscribeWindowParkVisibility: (onChange: () => void) => {
    park.listeners.add(onChange)
    return () => park.listeners.delete(onChange)
  }
}))

import { createPanelWatchdog } from './plugin-panel-watchdog'

function setParkVisible(visible: boolean): void {
  park.visible = visible
  for (const listener of park.listeners) {
    listener()
  }
}

describe('createPanelWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    park.visible = true
    park.listeners.clear()
  })

  afterEach(() => vi.useRealTimers())

  it('drops a probe in flight when the window parks hidden, and probes afresh when shown', () => {
    const pings: number[] = []
    const onUnresponsive = vi.fn()
    const watchdog = createPanelWatchdog({
      sendPing: (pingId) => pings.push(pingId),
      onUnresponsive,
      pingIntervalMs: 10_000,
      pongTimeoutMs: 5_000
    })
    watchdog.start()
    expect(pings).toEqual([0])

    // Hidden before the pong: a hidden window's answer is no evidence either way.
    setParkVisible(false)
    vi.advanceTimersByTime(60_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    setParkVisible(true)
    expect(pings).toEqual([0, 1])
    watchdog.handlePong(0)
    vi.advanceTimersByTime(5_000)
    expect(onUnresponsive).toHaveBeenCalledTimes(1)
    watchdog.stop()
  })
})
