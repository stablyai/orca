import type { OpenShellAccessRequestList } from '#shared/remote-runtime/openshell/openshell-access-requests'
import { errorMessage } from '#shared/errors/error-message'

const FAST_POLL_MS = 10_000
const SLOW_POLL_MS = 60_000

type OpenShellAccessRequestPoller = {
  /** Reads now and restarts the fast cadence, e.g. after a decision or a runtime change. */
  refresh: () => void
  stop: () => void
}

/** Polls OpenShell's pending rules while a sandbox runs: fast while requests wait, backing off when
 *  none do, and stopped when no sandbox runs or `isEnabled` turns false until `refresh` re-arms it. */
function createOpenShellAccessRequestPoller(
  onList: (list: OpenShellAccessRequestList) => void,
  isEnabled: () => boolean,
  /** A failed read is not an empty list: callers keep what they last showed. */
  onError: (message: string) => void
): OpenShellAccessRequestPoller {
  let timer: ReturnType<typeof setTimeout> | null = null
  let delay = FAST_POLL_MS
  let generation = 0
  let stopped = false

  const clear = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  const tick = async (current: number): Promise<void> => {
    const api = window.api?.ephemeralVm
    if (stopped || !isEnabled() || !api?.listOpenShellAccessRequests) {
      return
    }
    let list: OpenShellAccessRequestList
    try {
      list = await api.listOpenShellAccessRequests()
    } catch (error) {
      if (stopped || current !== generation) {
        return
      }
      onError(errorMessage(error))
      delay = Math.min(delay * 2, SLOW_POLL_MS)
      timer = setTimeout(() => void tick(current), delay)
      return
    }
    if (stopped || current !== generation) {
      return
    }
    onList(list)
    if (!list.hasSandboxes) {
      return
    }
    delay = list.requests.length > 0 ? FAST_POLL_MS : Math.min(delay * 2, SLOW_POLL_MS)
    timer = setTimeout(() => void tick(current), delay)
  }

  return {
    refresh: () => {
      clear()
      generation += 1
      delay = FAST_POLL_MS
      void tick(generation)
    },
    stop: () => {
      stopped = true
      clear()
    }
  }
}

type OpenShellAccessRequestListener = {
  onList: (list: OpenShellAccessRequestList) => void
  isEnabled: () => boolean
  onError?: (message: string) => void
}

// Each read spawns the CLI once per sandbox, so the toasts and Settings share one poller.
const listeners = new Set<OpenShellAccessRequestListener>()
let sharedPoller: OpenShellAccessRequestPoller | null = null

const enabledListeners = (): OpenShellAccessRequestListener[] =>
  [...listeners].filter((listener) => listener.isEnabled())

/** Reads now, e.g. after a decision or when a listener's `isEnabled` changed. */
export function refreshOpenShellAccessRequests(): void {
  sharedPoller?.refresh()
}

/** Delivers every read to `listener`, starting with one now, until the returned call. */
export function watchOpenShellAccessRequests(listener: OpenShellAccessRequestListener): () => void {
  listeners.add(listener)
  if (!sharedPoller) {
    const poller = createOpenShellAccessRequestPoller(
      (list) => enabledListeners().forEach((entry) => entry.onList(list)),
      () => enabledListeners().length > 0,
      (message) => enabledListeners().forEach((entry) => entry.onError?.(message))
    )
    const unsubscribe = window.api?.ephemeralVm?.onRuntimesChanged?.(poller.refresh)
    sharedPoller = {
      refresh: poller.refresh,
      stop: () => {
        unsubscribe?.()
        poller.stop()
      }
    }
  }
  refreshOpenShellAccessRequests()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      sharedPoller?.stop()
      sharedPoller = null
    }
  }
}
