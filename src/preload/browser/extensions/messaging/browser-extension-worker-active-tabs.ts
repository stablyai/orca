import {
  BROWSER_EXTENSION_API_ACTIVE_TABS_URL,
  decodeBrowserExtensionWireJson
} from '../../../../shared/browser/extensions/browser-extension-worker-api'
import type { BrowserExtensionActiveTabsSync } from './browser-extension-runtime-messaging'

const ACTIVE_TABS_READY_TIMEOUT_MS = 500
const ACTIVE_TABS_RETRY_DELAY_MS = 1000

export type WorkerActiveTabsController = {
  sync: BrowserExtensionActiveTabsSync
  isRequested: () => boolean
  onStreamOpened: (subscribedOnOpen: boolean) => void
  onStreamDropped: () => void
  onConnectAttemptFailed: () => void
  onEventsStopped: () => void
  onSnapshotPush: (ids: number[]) => void
}

/** Lazily subscribes a worker to active-tab snapshots only once a runtime messaging listener registers. */
export function createWorkerActiveTabsController(
  tokenReady: Promise<string | null>,
  post: (url: string, body: unknown) => Promise<Response>
): WorkerActiveTabsController {
  let latestActiveTabIds: number[] | null = null
  let activeTabsSynced = false
  let activeTabsRequested = false
  let receivedActiveTabsPush = false
  let streamConnected = false
  let streamGeneration = 0
  let eventsStopped = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  const listeners: ((tabIds: number[] | null) => void)[] = []
  let activeTabsReady: Promise<void> | null = null
  let resolveActiveTabsReady: () => void = () => {}

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const notify = (tabIds: number[] | null): void => {
    if (tabIds === null) {
      latestActiveTabIds = null
      activeTabsSynced = false
    } else {
      latestActiveTabIds = tabIds
      activeTabsSynced = true
    }
    for (const listener of listeners) {
      listener(tabIds)
    }
    if (tabIds !== null) {
      resolveActiveTabsReady()
    }
  }

  const scheduleRetry = (generation: number): void => {
    if (
      retryTimer !== null ||
      eventsStopped ||
      !streamConnected ||
      generation !== streamGeneration ||
      activeTabsSynced ||
      receivedActiveTabsPush
    ) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (
        !eventsStopped &&
        streamConnected &&
        generation === streamGeneration &&
        !activeTabsSynced &&
        !receivedActiveTabsPush
      ) {
        void requestSubscription(generation)
      }
    }, ACTIVE_TABS_RETRY_DELAY_MS)
  }

  const requestSubscription = async (generation: number): Promise<void> => {
    const token = await tokenReady
    if (!token || generation !== streamGeneration || !streamConnected) {
      return
    }
    try {
      const response = await post(BROWSER_EXTENSION_API_ACTIVE_TABS_URL, { token })
      if (!response.ok) {
        if (generation === streamGeneration) {
          resolveActiveTabsReady()
          if (response.status >= 500) {
            scheduleRetry(generation)
          }
        }
        return
      }
      const result = decodeBrowserExtensionWireJson(await response.text())
      if (generation !== streamGeneration || !streamConnected) {
        return
      }
      if (!receivedActiveTabsPush && Array.isArray(result)) {
        clearRetryTimer()
        notify(result.filter((id): id is number => typeof id === 'number'))
      } else {
        resolveActiveTabsReady()
        if (!receivedActiveTabsPush) {
          scheduleRetry(generation)
        }
      }
    } catch {
      if (generation === streamGeneration) {
        resolveActiveTabsReady()
        scheduleRetry(generation)
      }
    }
  }

  return {
    sync: {
      subscribe: () => {
        if (!activeTabsRequested) {
          activeTabsRequested = true
          if (!activeTabsSynced && !eventsStopped) {
            activeTabsReady = new Promise<void>((resolve) => {
              resolveActiveTabsReady = resolve
            })
          }
          if (streamConnected) {
            void requestSubscription(streamGeneration)
          }
        }
        return latestActiveTabIds
      },
      onChange: (handler) => {
        listeners.push(handler)
      },
      whenReady: () => {
        if (activeTabsSynced || eventsStopped || !activeTabsReady) {
          return Promise.resolve()
        }
        const pending = activeTabsReady
        return new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            console.warn('[browser-extensions] Active tab sync timed out on worker start')
            resolve()
          }, ACTIVE_TABS_READY_TIMEOUT_MS)
          void pending.then(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
    },
    isRequested: () => activeTabsRequested,
    onStreamOpened: (subscribedOnOpen) => {
      clearRetryTimer()
      streamGeneration += 1
      streamConnected = true
      receivedActiveTabsPush = false
      if (!subscribedOnOpen && activeTabsRequested) {
        void requestSubscription(streamGeneration)
      }
    },
    onStreamDropped: () => {
      clearRetryTimer()
      streamConnected = false
      streamGeneration += 1
      // Fail closed if the event stream drops while the worker stays alive; reconnect sends a fresh snapshot.
      if (activeTabsRequested) {
        notify(null)
      }
      resolveActiveTabsReady()
    },
    onConnectAttemptFailed: () => {
      resolveActiveTabsReady()
    },
    onEventsStopped: () => {
      clearRetryTimer()
      eventsStopped = true
      resolveActiveTabsReady()
    },
    onSnapshotPush: (ids) => {
      clearRetryTimer()
      receivedActiveTabsPush = true
      notify(ids)
    }
  }
}
