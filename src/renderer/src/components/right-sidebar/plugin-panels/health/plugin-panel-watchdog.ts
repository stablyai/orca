import {
  PANEL_WATCHDOG_PING_INTERVAL_MS,
  PANEL_WATCHDOG_PONG_TIMEOUT_MS
} from '../../../../../../shared/plugins/frames/plugin-frame-bridge'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { yieldToEventLoop } from '../../../../../../shared/concurrency/event-loop-yield'

/** Ping/pong deadlines mark unresponsive panels; busy-loop containment requires a separate Chromium renderer, gated by Electron tests. */

/** A deadline timer firing this much later than asked means the host was throttled or asleep, so the guest never got its full window. */
const LATE_DEADLINE_GRACE_MS = 1_000

export type PanelWatchdogOptions = {
  /** A guest's promise settles once main has relayed the ping, so a stalled main leaves it pending. */
  sendPing: (pingId: number) => Promise<void> | void
  onUnresponsive: () => void
  pingIntervalMs?: number
  pongTimeoutMs?: number
}

export type PanelWatchdog = {
  start(): void
  stop(): void
  handlePong(pingId: number): void
}

export function createPanelWatchdog(options: PanelWatchdogOptions): PanelWatchdog {
  const pingIntervalMs = options.pingIntervalMs ?? PANEL_WATCHDOG_PING_INTERVAL_MS
  const pongTimeoutMs = options.pongTimeoutMs ?? PANEL_WATCHDOG_PONG_TIMEOUT_MS
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  let nextPingId = 0
  let awaitedPingId: number | null = null
  let active = false
  let unsubscribeVisibility: (() => void) | null = null

  const clearDeadline = (): void => {
    if (deadlineTimer) {
      clearTimeout(deadlineTimer)
      deadlineTimer = null
    }
  }

  const relayPing = async (pingId: number): Promise<void> => {
    try {
      await options.sendPing(pingId)
    } catch {
      // Main answered that the guest is gone, so no pong will come.
    }
  }

  const armDeadline = (pingId: number): void => {
    clearDeadline()
    const armedAt = Date.now()
    deadlineTimer = setTimeout(() => void onDeadline(pingId, armedAt), pongTimeoutMs)
  }

  const ping = async (): Promise<void> => {
    if (!active || awaitedPingId !== null) {
      // A ping is already outstanding; its deadline will fire first.
      return
    }
    // Pause hidden pings; use park visibility because macOS can wedge raw visibilityState at hidden indefinitely.
    if (!getWindowParkVisible()) {
      return
    }
    const pingId = nextPingId++
    awaitedPingId = pingId
    await relayPing(pingId)
    if (awaitedPingId === pingId) {
      armDeadline(pingId)
    }
  }

  const onDeadline = async (pingId: number, armedAt: number): Promise<void> => {
    deadlineTimer = null
    // Why re-arm: a throttled or asleep host fires timers late, so the guest never got a full window to answer.
    if (Date.now() - armedAt > pongTimeoutMs + LATE_DEADLINE_GRACE_MS) {
      await relayPing(pingId)
      if (active && awaitedPingId === pingId) {
        armDeadline(pingId)
      }
      return
    }
    // Why resend: main relays in order, so a pong held up by a stall there or here lands before this settles.
    await relayPing(pingId)
    await yieldToEventLoop()
    if (awaitedPingId !== pingId) {
      return
    }
    active = false
    awaitedPingId = null
    if (pingTimer) {
      clearInterval(pingTimer)
      pingTimer = null
    }
    options.onUnresponsive()
  }

  return {
    start() {
      if (active) {
        return
      }
      // StrictMode restarts effects after cleanup; stopped watchdogs must support reuse.
      active = true
      awaitedPingId = null
      clearDeadline()
      pingTimer = setInterval(() => void ping(), pingIntervalMs)
      unsubscribeVisibility?.()
      // Ping immediately on resume instead of waiting out the interval that kept ticking while hidden.
      unsubscribeVisibility = subscribeWindowParkVisibility(() => {
        if (getWindowParkVisible()) {
          void ping()
          return
        }
        // A probe straddling a hide is judged by the resume ping instead.
        clearDeadline()
        awaitedPingId = null
      })
      void ping()
    },
    stop() {
      active = false
      unsubscribeVisibility?.()
      unsubscribeVisibility = null
      if (pingTimer) {
        clearInterval(pingTimer)
        pingTimer = null
      }
      clearDeadline()
      awaitedPingId = null
    },
    handlePong(pingId) {
      if (active && pingId === awaitedPingId) {
        awaitedPingId = null
        clearDeadline()
      }
    }
  }
}
