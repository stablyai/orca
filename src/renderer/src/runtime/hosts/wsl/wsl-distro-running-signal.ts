/**
 * Main's signal that a WSL distro which refused a background read (it was stopped) now runs,
 * however it started; listeners get the distro lower-cased, or `null` when the backend restarted
 * and every still-refused panel must ask again. Returns an unsubscribe; a no-op where neither
 * bridge is present (web client).
 */
type WslRunningListener = (distro: string | null) => void

const BACKEND_UNAVAILABLE_CODE = 'backend_unavailable'
const BACKEND_UNAVAILABLE_MESSAGE = /(?:^|:\s*)backend_unavailable(?:$|:)/

const listeners = new Set<WslRunningListener>()
let stopHostSignals: (() => void) | null = null
let boundRunning: unknown = null
let boundReady: unknown = null
let activeSignalId = 0
let nextSignalId = 0

function dispatch(distro: string | null): void {
  const prev = activeSignalId
  activeSignalId = ++nextSignalId
  try {
    for (const listener of Array.from(listeners)) {
      if (listeners.has(listener)) {
        listener(distro)
      }
    }
  } finally {
    activeSignalId = prev
  }
}

/** Non-zero while dispatching one signal wave, so shared trackers never treat it as a second wave. */
export function currentWslRunningSignalId(): number {
  return activeSignalId
}

/** True when a forwarded IPC read failed because the backend died before answering. */
export function isBackendUnavailableError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  if ('code' in error && error.code === BACKEND_UNAVAILABLE_CODE) {
    return true
  }
  return error instanceof Error && BACKEND_UNAVAILABLE_MESSAGE.test(error.message)
}

export function subscribeWslDistroRunning(listener: WslRunningListener): () => void {
  const onRunning = window.api?.preflight?.onWslDistroRunning
  const onBackendReady = window.api?.agentStatus?.onBackendReady
  if (typeof onRunning !== 'function' && typeof onBackendReady !== 'function') {
    return () => {}
  }
  if (listeners.size === 0 || boundRunning !== onRunning || boundReady !== onBackendReady) {
    stopHostSignals?.()
    const stopRunning =
      typeof onRunning === 'function'
        ? onRunning((distro) => dispatch(distro.trim().toLowerCase()))
        : null
    const stopReady =
      typeof onBackendReady === 'function' ? onBackendReady(() => dispatch(null)) : null
    boundRunning = onRunning ?? null
    boundReady = onBackendReady ?? null
    stopHostSignals = () => {
      stopRunning?.()
      stopReady?.()
    }
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopHostSignals?.()
      stopHostSignals = null
      boundRunning = null
      boundReady = null
    }
  }
}
