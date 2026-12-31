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

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  // yieldToEventLoop() uses setTimeout(resolve, 0), which Vitest fake timers clamp to 1 ms.
  await vi.advanceTimersByTimeAsync(1)
}

describe('createPanelWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
    })
    park.visible = true
    park.listeners.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('tolerates two consecutive missed pongs and resets the counter on pong', async () => {
    const { pings, onUnresponsive, watchdog } = watch()
    watchdog.start()
    await advance(0)
    expect(pings).toEqual([0])

    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    watchdog.handlePong(0)

    await advance(10_000)
    expect(pings.at(-1)).toBe(1)
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    watchdog.handlePong(1)
    expect(onUnresponsive).not.toHaveBeenCalled()
    watchdog.stop()
  })

  it('suspends the panel after three consecutive missed pongs', async () => {
    const { pings, onUnresponsive, watchdog } = watch()
    watchdog.start()
    await advance(0)

    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await advance(4_990)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await advance(10)

    expect(onUnresponsive).toHaveBeenCalledTimes(1)
    expect(park.listeners.size).toBe(0)

    const pingsAtSuspend = pings.length
    await advance(30_000)
    expect(pings).toHaveLength(pingsAtSuspend)
    expect(onUnresponsive).toHaveBeenCalledTimes(1)
  })

  it('re-arms a late deadline without burning a strike and ignores wall-clock jumps', async () => {
    let monotonicMs = 0
    vi.spyOn(performance, 'now').mockImplementation(() => monotonicMs)
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000)

    const { onUnresponsive, watchdog } = watch()
    watchdog.start()
    await advance(0)

    // A throttled or asleep host fires past the grace window and re-arms without a strike.
    monotonicMs = 6_500
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    // Forward wall-clock jumps do not make on-time monotonic deadlines look late.
    dateSpy.mockReturnValue(121_000)
    monotonicMs = 11_500
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    dateSpy.mockReturnValue(241_000)
    monotonicMs = 16_500
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    dateSpy.mockReturnValue(361_000)
    monotonicMs = 21_500
    await advance(5_000)
    expect(onUnresponsive).toHaveBeenCalledTimes(1)
  })

  it('resets unanswered misses when the window parks hidden and resumes', async () => {
    const { pings, onUnresponsive, watchdog } = watch()
    watchdog.start()
    await advance(0)

    await advance(5_000)
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    setParkVisible(false)
    await advance(60_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    setParkVisible(true)
    await advance(0)
    expect(pings.at(-1)).toBe(1)

    // A stale pong from before the hide does not answer the resumed probe.
    watchdog.handlePong(0)
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await advance(5_000)
    expect(onUnresponsive).toHaveBeenCalledTimes(1)
    watchdog.stop()
  })

  it('resets unanswered misses across stop and start', async () => {
    const { onUnresponsive, watchdog } = watch()
    watchdog.start()
    await advance(0)

    await advance(5_000)
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    watchdog.stop()
    watchdog.start()
    await advance(0)

    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await advance(5_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    await advance(5_000)
    expect(onUnresponsive).toHaveBeenCalledTimes(1)
  })

  it('does not suspend or re-arm if stopped while an onDeadline resend is in flight', async () => {
    const main = stallableMain()
    const { onUnresponsive, watchdog } = watch(main.relay)
    watchdog.start()
    await advance(0)

    await advance(5_000)
    await advance(5_000)
    main.block()
    await advance(5_000)

    watchdog.stop()
    main.release()
    await advance(20_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
  })

  it('keeps a panel whose pong waited in a stalled main past the deadline', async () => {
    const main = stallableMain()
    const { pings, onUnresponsive, watchdog } = watch(main.relay)
    watchdog.start()
    await advance(1_000)
    main.block()
    await advance(40_000)
    expect(onUnresponsive).not.toHaveBeenCalled()

    main.release()
    await Promise.resolve()
    watchdog.handlePong(0)
    await advance(10_000)
    expect(onUnresponsive).not.toHaveBeenCalled()
    expect(pings.at(-1)).toBe(1)
    watchdog.stop()
  })
})
