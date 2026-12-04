import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export function releaseDeferredCwdFence(session: ConnectPanePtySession): void {
  if (!session.transport.getPtyId()) {
    session.transport.abandonPreconnectInput?.()
    try {
      session.deps.onDeferredCwdSpawnFailed?.()
    } catch {
      // Cleanup must not turn a settled spawn into an unhandled rejection.
    }
  }
}

export function clearPendingSpawnSerializer(
  paneKey: string,
  declaration: Promise<number | null>
): void {
  // A slow declaration must not block a successor spawn.
  void declaration.then((generation) => {
    if (typeof generation === 'number') {
      void window.api.pty.clearPendingPaneSerializer(paneKey, generation).catch(() => {})
    }
  })
}
