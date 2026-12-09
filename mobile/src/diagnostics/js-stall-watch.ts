import AsyncStorage from '@react-native-async-storage/async-storage'
import { AppState } from 'react-native'
import { currentAppStateStatus } from '../platform/app-state-status'
import { connectionLogStore } from './connection/persisted-connection-log-store'
import { NATIVE_APP_LOG_ID } from './native-render-log'

const TICK_MS = 2000
// Shorter gaps are ordinary long renders; past this, taps read as dead.
const STALL_MS = 3000
// When JS last ran in front; cleared on leaving, so one found at launch is a session JS never saw end.
const ALIVE_KEY = 'orca.mobile.js-alive.v1'
const ALIVE_EVERY_TICKS = 5

// A JS thread that never comes back writes nothing, so the next launch reports it instead.
async function reportUnendedSession(): Promise<void> {
  const aliveAt = Number(await AsyncStorage.getItem(ALIVE_KEY).catch(() => null))
  if (!Number.isFinite(aliveAt) || aliveAt <= 0) {
    return
  }
  const ts = Date.now()
  connectionLogStore.append(NATIVE_APP_LOG_ID, {
    id: `js-unended-${ts}`,
    ts,
    level: 'warn',
    code: 'js-thread-stalled',
    message: 'Last session ended without leaving the foreground',
    detail: `Crashed, killed or hung; JS thread last ran ${new Date(aliveAt).toISOString()}`
  })
}

/** Logs each time the JS thread fell seconds behind while the app was in front, so a dead-taps report says why. */
export function startJsStallWatch(): () => void {
  let last = performance.now()
  let ticks = 0
  const markAlive = (): void => {
    void AsyncStorage.setItem(ALIVE_KEY, String(Date.now())).catch(() => undefined)
  }
  const clearAlive = (): void => {
    void AsyncStorage.removeItem(ALIVE_KEY).catch(() => undefined)
  }
  // Held one tick: a foreground change delivered after an overdue tick means the app was away, not stalled.
  let suspect: number | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  const tick = (): void => {
    if (suspect !== null) {
      const ts = Date.now()
      connectionLogStore.append(NATIVE_APP_LOG_ID, {
        id: `js-stall-${ts}`,
        ts,
        level: 'warn',
        code: 'js-thread-stalled',
        message: 'App stopped responding to taps',
        detail: `A ${TICK_MS / 1000}s timer fired ${Math.round(suspect / 1000)}s late`
      })
      suspect = null
    }
    const now = performance.now()
    const late = now - last - TICK_MS
    last = now
    if (late >= STALL_MS && currentAppStateStatus() === 'active') {
      suspect = late
    }
    if (++ticks % ALIVE_EVERY_TICKS === 0) {
      markAlive()
    }
  }
  let stopped = false
  const sync = (): void => {
    if (stopped) {
      return
    }
    suspect = null
    last = performance.now()
    const active = currentAppStateStatus() === 'active'
    if (active && timer === null) {
      timer = setInterval(tick, TICK_MS)
      markAlive()
    } else if (!active && timer !== null) {
      clearInterval(timer)
      timer = null
      clearAlive()
    }
  }
  const subscription = AppState.addEventListener('change', sync)
  // Read the last session's mark first, then settle the key: reported once, and marked again if in front.
  void reportUnendedSession().finally(() => {
    sync()
    if (stopped) {
      return
    }
    if (timer === null) {
      clearAlive()
    } else {
      markAlive()
    }
  })
  return () => {
    stopped = true
    subscription.remove()
    if (timer !== null) {
      clearInterval(timer)
    }
    clearAlive()
  }
}
