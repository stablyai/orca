import { ipcOrRuntimeTargetForHostId } from '../../rpc/targets/runtime-client-target'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isBackendUnavailableError, subscribeWslDistroRunning } from './wsl-distro-running-signal'

/** How often a refused read is re-asked from a host whose running signal cannot reach us. */
export const REFUSED_WSL_READ_REPOLL_MS = 30_000

/**
 * Runs `read` and, while a stopped WSL distro refuses it, re-asks once that distro runs: on
 * main's running signal for this app's repos, or for a paired host (whose signal never reaches
 * this window) on window focus and every 30 s while visible. Returns a cancel.
 */
export function watchRefusedWslRead<T>(args: {
  hostId: ExecutionHostId
  read: () => Promise<T>
  /** The distro that refused this result, or undefined when it answered. */
  refusedDistro: (result: T) => string | undefined
  onResult: (result: T) => void
  onError: (error: unknown) => void
}): () => void {
  let cancelled = false
  let inFlight = false
  let refused: string | null = null
  let awaitingBackendReady = false
  // Running signals that land while main is still answering would otherwise be missed.
  let ranDuringRead = new Set<string | null>()
  let repoll: ReturnType<typeof setInterval> | null = null
  const hearsHostSignal =
    ipcOrRuntimeTargetForHostId(args.hostId)?.kind === 'local' &&
    typeof window.api?.preflight?.onWslDistroRunning === 'function'

  const reaskFromPairedHost = (): void => {
    if (refused && !inFlight && document.visibilityState === 'visible') {
      load()
    }
  }
  const syncRepoll = (): void => {
    if (refused && !hearsHostSignal && !repoll) {
      repoll = setInterval(reaskFromPairedHost, REFUSED_WSL_READ_REPOLL_MS)
    } else if (!refused && repoll) {
      clearInterval(repoll)
      repoll = null
    }
  }
  const replayIfNeeded = (): void => {
    if (
      (refused && ranDuringRead.has(refused)) ||
      ((refused || awaitingBackendReady) && ranDuringRead.has(null))
    ) {
      load()
    }
  }
  function load(): void {
    inFlight = true
    ranDuringRead = new Set()
    args.read().then(
      (result) => {
        inFlight = false
        if (cancelled) {
          return
        }
        awaitingBackendReady = false
        args.onResult(result)
        refused = args.refusedDistro(result)?.toLowerCase() ?? null
        syncRepoll()
        replayIfNeeded()
      },
      (error: unknown) => {
        inFlight = false
        if (cancelled) {
          return
        }
        if ((refused || hearsHostSignal) && isBackendUnavailableError(error)) {
          awaitingBackendReady = hearsHostSignal
          replayIfNeeded()
        } else {
          awaitingBackendReady = false
          args.onError(error)
        }
      }
    )
  }

  // Subscribed before the first read, so no running signal can fall between answer and listener.
  const stopListening = hearsHostSignal
    ? subscribeWslDistroRunning((distro) => {
        if (inFlight) {
          ranDuringRead.add(distro)
        } else if (distro === null ? refused || awaitingBackendReady : distro === refused) {
          load()
        }
      })
    : null
  if (!hearsHostSignal) {
    window.addEventListener('focus', reaskFromPairedHost)
  }
  load()
  return () => {
    cancelled = true
    stopListening?.()
    if (!hearsHostSignal) {
      window.removeEventListener('focus', reaskFromPairedHost)
    }
    if (repoll) {
      clearInterval(repoll)
    }
  }
}
