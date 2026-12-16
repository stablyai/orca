import { useEffect } from 'react'
import { scheduleAfterInputQuiet } from '@/lib/window-activity/input-quiet-scheduler'

const PRESENCE_EVENTS = ['pointermove', 'pointerdown', 'wheel', 'touchstart'] as const
const LISTENER_OPTIONS: AddEventListenerOptions = { capture: true, passive: true }
const QUIET_OPTIONS = { delayMs: 500, quietMs: 300, idleTimeoutMs: 1_000, maxWaitMs: 2_000 }

/**
 * Preloads a lazy chunk after the user first reaches this window, so untouched windows never hold it.
 * A modifier keydown loads at once because its shortcut may be the very next key.
 */
export function usePreloadOnUserPresence(preload: () => void, enabled = true): void {
  useEffect(() => {
    if (!enabled) {
      return undefined
    }
    let cancelScheduled: (() => void) | null = null
    const removePresenceListeners = (): void => {
      for (const eventName of PRESENCE_EVENTS) {
        window.removeEventListener(eventName, onPresence, LISTENER_OPTIONS)
      }
    }
    const cleanup = (): void => {
      removePresenceListeners()
      window.removeEventListener('keydown', onKeyDown, LISTENER_OPTIONS)
      cancelScheduled?.()
      cancelScheduled = null
    }
    const preloadNow = (): void => {
      cleanup()
      preload()
    }
    function onPresence(): void {
      removePresenceListeners()
      if (cancelScheduled === null) {
        cancelScheduled = scheduleAfterInputQuiet(preloadNow, QUIET_OPTIONS)
      }
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        preloadNow()
        return
      }
      onPresence()
    }
    window.addEventListener('keydown', onKeyDown, LISTENER_OPTIONS)
    for (const eventName of PRESENCE_EVENTS) {
      window.addEventListener(eventName, onPresence, LISTENER_OPTIONS)
    }
    return cleanup
  }, [preload, enabled])
}
