import {
  PANEL_WATCHDOG_PING_INTERVAL_MS,
  PANEL_WATCHDOG_PONG_TIMEOUT_MS
} from '../../../../../../shared/plugins/frames/plugin-frame-bridge'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'

/** Ping/pong deadlines mark unresponsive panels; busy-loop containment requires a separate Chromium renderer, gated by Electron tests. */

export type PanelWatchdogTiming = {
  pingIntervalMs: number
  pongTimeoutMs: number
}

/**
 * A kept panel's page while hidden: a slow heartbeat, so a page that hangs unseen is closed
 * instead of held for its whole keep time. The page answers from a message handler, not a timer,
 * so hidden-page timer throttling does not delay the pong; the longer deadline covers a hidden
 * guest's process running at background priority.
 */
export const PANEL_HIDDEN_WATCHDOG_TIMING: PanelWatchdogTiming = {
  pingIntervalMs: 60_000,
  pongTimeoutMs: 30_000
}

export type PanelWatchdogOptions = {
  sendPing: (pingId: number) => void
  onUnresponsive: () => void
  pingIntervalMs?: number
  pongTimeoutMs?: number
}

export type PanelWatchdog = {
  /** `timing` replaces the options' deadlines until the next start. */
  start(timing?: PanelWatchdogTiming): void
  stop(): void
  handlePong(pingId: number): void
}

export function createPanelWatchdog(options: PanelWatchdogOptions): PanelWatchdog {
  const defaultTiming: PanelWatchdogTiming = {
    pingIntervalMs: options.pingIntervalMs ?? PANEL_WATCHDOG_PING_INTERVAL_MS,
    pongTimeoutMs: options.pongTimeoutMs ?? PANEL_WATCHDOG_PONG_TIMEOUT_MS
  }
  let pongTimeoutMs = defaultTiming.pongTimeoutMs
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  let nextPingId = 0
  let awaitedPingId: number | null = null
  let active = false
  let generation = 0
  let unsubscribeVisibility: (() => void) | null = null

  const clearDeadline = (): void => {
    if (deadlineTimer) {
      clearTimeout(deadlineTimer)
      deadlineTimer = null
    }
  }

  const ping = (): void => {
    if (!active || awaitedPingId !== null) {
      // A ping is already outstanding; its deadline will fire first.
      return
    }
    // Pause hidden pings; use park visibility because macOS can wedge raw visibilityState at hidden indefinitely.
    if (!getWindowParkVisible()) {
      return
    }
    awaitedPingId = nextPingId++
    options.sendPing(awaitedPingId)
    const deadlineGeneration = generation
    deadlineTimer = setTimeout(() => {
      if (active && generation === deadlineGeneration && awaitedPingId !== null) {
        active = false
        if (pingTimer) {
          clearInterval(pingTimer)
          pingTimer = null
        }
        deadlineTimer = null
        awaitedPingId = null
        options.onUnresponsive()
      }
    }, pongTimeoutMs)
  }

  return {
    start(timing = defaultTiming) {
      if (active) {
        return
      }
      // StrictMode restarts effects after cleanup; stopped watchdogs must support reuse.
      // Ping ids keep counting across restarts, so a late pong to a ping sent under the other
      // timing never answers this one.
      generation += 1
      active = true
      awaitedPingId = null
      clearDeadline()
      pongTimeoutMs = timing.pongTimeoutMs
      pingTimer = setInterval(ping, timing.pingIntervalMs)
      unsubscribeVisibility?.()
      // Ping immediately on resume instead of waiting out the interval that kept ticking while hidden.
      unsubscribeVisibility = subscribeWindowParkVisibility(() => {
        if (getWindowParkVisible()) {
          ping()
        }
      })
      ping()
    },
    stop() {
      active = false
      generation += 1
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
