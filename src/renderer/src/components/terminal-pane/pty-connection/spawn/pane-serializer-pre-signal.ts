import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/** Declares the pane's serializer before its spawn; the captured generation later settles or clears ownership. */
export function preSignalPaneSerializer(
  session: Pick<ConnectPanePtySession, 'runtimeEnvironmentId' | 'cacheKey'>
): { preSignalPromise: Promise<number | null>; clearPreSignaledSerializer: () => void } {
  // Declare before spawn to suppress daemon seeding; ordered Electron IPC needs no await.
  const preSignalPromise = session.runtimeEnvironmentId
    ? Promise.resolve(null)
    : window.api.pty.declarePendingPaneSerializer(session.cacheKey).catch(() => null)
  const clearPreSignaledSerializer = (): void => {
    // Slow serializer declarations must not block successor spawns; finish disposed pre-bind cleanup independently.
    void preSignalPromise.then((gen) =>
      typeof gen === 'number'
        ? window.api.pty.clearPendingPaneSerializer(session.cacheKey, gen).catch(() => {})
        : undefined
    )
  }
  return { preSignalPromise, clearPreSignaledSerializer }
}
