import {
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  isForwardedCoreDisconnect
} from '../../../../../shared/backend/backend-document-ipc'

const BACKEND_UNAVAILABLE_MESSAGE = /(?:^|:\s*)backend_unavailable(?:$|:)/

/** True when a forwarded IPC read failed because the backend died before answering. */
export function isBackendUnavailableError(error: unknown, forwardedOnly = false): boolean {
  if (forwardedOnly) {
    return error instanceof Error && isForwardedCoreDisconnect(error.message)
  }
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  return (
    code === BACKEND_RUNTIME_UNAVAILABLE_CODE ||
    (error instanceof Error && BACKEND_UNAVAILABLE_MESSAGE.test(error.message))
  )
}

const readyListeners = new Set<() => void>()
let stopSharedReady: (() => void) | null = null

/** Shared listener for `agentStatus:backendReady` so many open views keep one IPC listener. */
export function subscribeBackendReady(listener: () => void): () => void {
  const onReady = window.api?.agentStatus?.onBackendReady
  if (typeof onReady !== 'function') {
    return () => undefined
  }
  if (!stopSharedReady) {
    stopSharedReady = onReady(() => {
      for (const notify of Array.from(readyListeners)) {
        if (readyListeners.has(notify)) {
          notify()
        }
      }
    })
  }
  readyListeners.add(listener)
  return () => {
    readyListeners.delete(listener)
    if (readyListeners.size === 0 && stopSharedReady) {
      const stop = stopSharedReady
      stopSharedReady = null
      stop()
    }
  }
}

/**
 * Main's signal that a WSL distro which refused a background read (it was stopped) now runs,
 * however it started; listeners get the distro lower-cased, or `null` on backend restart.
 * Returns an unsubscribe; a no-op where the bridge is absent (web client).
 */
export function subscribeWslDistroRunning(listener: (distro: string | null) => void): () => void {
  const onRunning = window.api?.preflight?.onWslDistroRunning
  const stopRunning =
    typeof onRunning === 'function'
      ? onRunning((distro) => listener(distro.trim().toLowerCase()))
      : undefined
  const stopReady = subscribeBackendReady(() => listener(null))
  return () => {
    stopRunning?.()
    stopReady()
  }
}
