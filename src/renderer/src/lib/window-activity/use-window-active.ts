import { useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

// Main's last report, kept by one relay listener for the window's lifetime: a view shown again reads
// it at once, with no wait for an answer in which it would count as inactive. Null until main answers.
let active: boolean | null = null
let lastWindowReactivation: number | undefined
let relayStarted = false
const listeners = new Set<() => void>()

function report(value: boolean): void {
  if (active !== value) {
    if (value && active === false) {
      lastWindowReactivation = performance.now()
    }
    active = value
    for (const listener of listeners) {
      listener()
    }
  }
}

function startRelay(): void {
  const ui = window.api.ui
  // Why feature-detect: without main's report the caller keeps its still state.
  if (
    relayStarted ||
    typeof ui.onWindowActiveChanged !== 'function' ||
    typeof ui.isWindowActive !== 'function'
  ) {
    return
  }
  relayStarted = true
  ui.onWindowActiveChanged(report)
  void ui
    .isWindowActive()
    .then((value) => {
      // A change reported while the query was in flight is newer than its answer.
      if (active === null) {
        report(value)
      }
    })
    .catch(() => {})
}

function subscribe(onChange: () => void): () => void {
  startRelay()
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

// Test and web shells may lack window.api.ui; they never report inactive.
const hasRelay = (): boolean =>
  typeof window !== 'undefined' && typeof window.api?.ui?.onWindowActiveChanged === 'function'

/** Main's last whole-window report (webview focus cannot fool it); null until main answers. */
export function readWindowActive(): boolean | null {
  if (hasRelay()) {
    startRelay()
  }
  return active
}

/** Calls `onChange` whenever main reports the window becoming active or inactive. */
export function onWindowActiveChange(onChange: () => void): () => void {
  return hasRelay() ? subscribe(onChange) : () => {}
}

export function readLastWindowReactivation(): number | undefined {
  return lastWindowReactivation
}

const readActive = (): boolean => active === true
const inactive = (): boolean => false

/** Whether this window is focused, shown and not minimized, as main reports it. Starts main's relay
 *  on first use, so windows that never need it pay nothing; false while disabled. */
export function useWindowActive(enabled: boolean): boolean {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeToNothing,
    enabled ? readActive : inactive,
    inactive
  )
}
