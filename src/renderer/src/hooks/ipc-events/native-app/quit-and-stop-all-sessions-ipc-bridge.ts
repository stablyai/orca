import { createLazyEventBridge } from '../lazy-event-bridge'

// Why consume on every path: main pushes and also queues the request, so only one path may act on it.
function consumePendingRequest(stopAllSessionsThenQuit: () => void): void {
  const pending = window.api.ui.consumePendingQuitAndStopAllSessions?.()
  if (!pending || typeof pending.then !== 'function') {
    return
  }
  void pending
    .then((requested) => {
      if (requested) {
        stopAllSessionsThenQuit()
      }
    })
    .catch(() => {})
}

/** Main confirmed Quit Completely; stop every session here, then let main quit. */
export function registerQuitAndStopAllSessionsIpcBridge(unsubs: (() => void)[]): void {
  const handlers = createLazyEventBridge(() => import('./quit-and-stop-all-sessions'))
  const stopAllSessionsThenQuit = handlers.bind((module) => void module.stopAllSessionsThenQuit())
  const consume = (): void => consumePendingRequest(stopAllSessionsThenQuit)
  unsubs.push(handlers.dispose)
  unsubs.push(window.api.ui.onQuitAndStopAllSessions?.(consume) ?? (() => {}))
  // Why: a window opened for the request can mount after main's push.
  consume()
}
