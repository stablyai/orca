import { BACKEND_RUNTIME_UNAVAILABLE_CODE } from '../../../../../shared/backend/backend-runtime-contract'

const BACKEND_UNAVAILABLE_MESSAGE = /(?:^|:\s*)backend_unavailable(?:$|:)/

/** True when a forwarded IPC read failed because the backend died before answering. */
export function isBackendUnavailableError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  return (
    code === BACKEND_RUNTIME_UNAVAILABLE_CODE ||
    (error instanceof Error && BACKEND_UNAVAILABLE_MESSAGE.test(error.message))
  )
}

/**
 * Main's signal that a WSL distro which refused a background read (it was stopped) now runs,
 * however it started; listeners get the distro lower-cased, or `null` on backend restart.
 * Returns an unsubscribe; a no-op where the bridge is absent (web client).
 */
export function subscribeWslDistroRunning(listener: (distro: string | null) => void): () => void {
  const onRunning = window.api?.preflight?.onWslDistroRunning
  const onReady = window.api?.agentStatus?.onBackendReady
  const stopRunning =
    typeof onRunning === 'function'
      ? onRunning((distro) => listener(distro.trim().toLowerCase()))
      : undefined
  const stopReady = typeof onReady === 'function' ? onReady(() => listener(null)) : undefined
  return () => {
    stopRunning?.()
    stopReady?.()
  }
}
