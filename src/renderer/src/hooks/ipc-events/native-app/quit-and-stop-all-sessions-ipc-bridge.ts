import { createLazyEventBridge, type LazyEventBridge } from '../lazy-event-bridge'
import type * as QuitHandlers from './quit-and-stop-all-sessions'

// Why consume on every path: main pushes and also queues the request, so only one path may act on it.
function consumePendingRequest(handlers: LazyEventBridge<typeof QuitHandlers>): void {
  const pending = window.api.ui.consumePendingQuitAndStopAllSessions?.()
  if (!pending || typeof pending.then !== 'function') {
    return
  }
  void pending
    .then((requested) => {
      if (requested) {
        // Main already removed it, so this must run even if this install was disposed meanwhile.
        handlers.runConsumed((module) => module.stopAllSessionsThenQuit())
      }
    })
    .catch(() => {})
}

/** Main confirmed Quit Completely; stop every session here, then let main quit. */
export function registerQuitAndStopAllSessionsIpcBridge(unsubs: (() => void)[]): void {
  const handlers = createLazyEventBridge(
    () => import('./quit-and-stop-all-sessions'),
    'quit-and-stop-all-sessions'
  )
  const consume = (): void => consumePendingRequest(handlers)
  unsubs.push(handlers.dispose)
  unsubs.push(window.api.ui.onQuitAndStopAllSessions?.(consume) ?? (() => {}))
  // Why: a window opened for the request can mount after main's push.
  consume()
}
