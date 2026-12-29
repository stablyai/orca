import { createLazyEventBridge, type LazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'
import type * as QuitHandlers from './quit-and-stop-all-sessions'
import { showStopAllFailure } from './stop-all-sessions-failure-toast'

// Why consume on every path: main pushes and also queues the request, so only one path may act on it.
async function consumePendingRequest(
  handlers: LazyEventBridge<typeof QuitHandlers>
): Promise<boolean> {
  try {
    const requested = await window.api.ui.consumePendingQuitAndStopAllSessions?.()
    if (requested) {
      // Main already removed it, so this must run even if this install was disposed meanwhile.
      handlers.runConsumed(
        (module) =>
          module.stopAllSessionsThenQuit(
            requested === true ? undefined : requested.backendIncarnation
          ),
        showStopAllFailure
      )
    }
    return Boolean(requested)
  } catch {
    return false
  }
}

async function takePushedRequest(handlers: LazyEventBridge<typeof QuitHandlers>): Promise<void> {
  // Load first: if that reloads the window, main still holds the request for the next mount.
  const loaded = await handlers.preload()
  const requested = await consumePendingRequest(handlers)
  if (!loaded && !requested) {
    // Failed recovery can outlast main's hold on the request; the user still confirmed a quit.
    showStopAllFailure()
  }
}

/** Main confirmed Quit Completely; stop every session here, then let main quit. */
export function registerQuitAndStopAllSessionsIpcBridge(unsubs: (() => void)[]): void {
  const handlers = createLazyEventBridge(
    () => import('./quit-and-stop-all-sessions'),
    'quit-and-stop-all-sessions'
  )
  unsubs.push(handlers.dispose)
  unsubs.push(
    window.api.ui.onQuitAndStopAllSessions?.(() => void takePushedRequest(handlers)) ?? (() => {})
  )
  // Why: a window opened for the request can mount after main's push.
  void consumePendingRequest(handlers)
}
