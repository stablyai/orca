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

function watch(sendPing: () => Promise<void> | void = () => {}) {
  const pings: number[] = []
  const onUnresponsive = vi.fn()
  const watchdog = createPanelWatchdog({
    sendPing: (pingId) => {
      pings.push(pingId)
      return sendPing()
    },
    onUnresponsive,
    pingIntervalMs: 10_000,
    pongTimeoutMs: 5_000
  })
  return { pings, onUnresponsive, watchdog }
}

/** Relays pings as main does: a stall holds every ping until it ends. */
function stallableMain() {
  let stall: PromiseWithResolvers<void> | null = null
  return {
    relay: () => stall?.promise,
    block: () => {
      stall = Promise.withResolvers<void>()
    },
    release: () => {
      stall?.resolve()
      stall = null
    }
  }
}

describe('createPanelWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    park.visible = true
    park.listeners.clear()
  })

  afterEach(() => vi.useRealTimers())

  it('drops a probe in flight when the window parks hidden, and probes afresh when shown', async () => {
    const { pings, onUnresponsive, watchdog } = watch()
    watchdog.start()
    expect(pings).toEqual([0])

    // Hidden before the pong: a hidden window's answer is no evidence either way.
    setParkVisible(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    setParkVisible(true)
    expect(pings).toEqual([0, 1])
    watchdog.handlePong(0)
    await vi.advanceTimersByTimeAsync(5_001)
    expect(onUnresponsive).toHaveBeenCalledTimes(1)
    watchdog.stop()
  })

  it('gives the panel its full 5 s once a stalled main relays the ping', async () => {
    const main = stallableMain()
    const { pings, onUnresponsive, watchdog } = watch(main.relay)
    main.block()
    watchdog.start()
    await vi.advanceTimersByTimeAsync(40_000)
    expect(pings).toEqual([0])
    main.release()
    await vi.advanceTimersByTimeAsync(4_999)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    expect(onUnresponsive).toHaveBeenCalledTimes(1)
  })

  it('keeps a panel whose pong waited in a stalled main past the deadline', async () => {
    const main = stallableMain()
    const { pings, onUnresponsive, watchdog } = watch(main.relay)
    watchdog.start()
    await vi.advanceTimersByTimeAsync(1_000)
    main.block()
    await vi.advanceTimersByTimeAsync(40_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    // Both arrive as main resumes, and the relay's answer can overtake the pong.
    main.release()
    await Promise.resolve()
    watchdog.handlePong(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    expect(pings.at(-1)).toBe(1)
  })
})
