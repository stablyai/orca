import {
  type BrowserDriverChangeEvent,
  hydrateBrowserDrivers,
  setDriverForBrowserPage
} from '@/runtime/browser/ownership/browser-mobile-driver-store'
import { registerBrowserRemoteViewerIpcBridge } from '@/app-shell/ipc-events/browser/browser-remote-viewer-ipc-bridge'
import {
  applyClientHostedBrowserRows,
  hydrateClientHostedBrowserRows
} from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import type { ClientHostedBrowserRowsEvent } from '../../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import { setDriverForPty, hydrateDrivers } from '@/lib/pane-manager/mobile-driver-state'
import {
  setFitOverride,
  hydrateOverrides
} from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { applyNativeChatLaunchDraftResolved } from '@/runtime/native-chat/launch-drafts/native-chat-launch-draft-runtime-resolution'
import type { RuntimeTerminalDriverState } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { useAppStore } from '@/store/index'

const MAX_PENDING_MOBILE_STATE_EVENTS = 300

type PendingMobileStateEvent =
  | {
      kind: 'fit'
      event: {
        ptyId: string
        mode: 'mobile-fit' | 'remote-desktop-fit' | 'desktop-fit'
        cols: number
        rows: number
      }
    }
  | { kind: 'driver'; event: { ptyId: string; driver: RuntimeTerminalDriverState } }

export function registerMobileDriverIpcBridge(unsubs: (() => void)[]): () => void {
  let mobileStateHydrated = false
  let browserDriversHydrated = false
  const pendingMobileStateEvents: PendingMobileStateEvent[] = []
  const pendingBrowserDriverEvents: BrowserDriverChangeEvent[] = []
  let disposed = false

  const applyPendingMobileStateEvents = (): void => {
    for (const pending of pendingMobileStateEvents) {
      if (pending.kind === 'fit') {
        const { ptyId, mode, cols, rows } = pending.event
        setFitOverride(ptyId, mode, cols, rows)
      } else {
        setDriverForPty(pending.event.ptyId, pending.event.driver)
      }
    }
    pendingMobileStateEvents.length = 0
  }
  const enqueue = (event: PendingMobileStateEvent): void => {
    pendingMobileStateEvents.push(event)
    while (pendingMobileStateEvents.length > MAX_PENDING_MOBILE_STATE_EVENTS) {
      pendingMobileStateEvents.shift()
    }
  }

  unsubs.push(
    window.api.runtime.onTerminalFitOverrideChanged((event) => {
      if (!mobileStateHydrated) {
        enqueue({ kind: 'fit', event })
        return
      }
      setFitOverride(event.ptyId, event.mode, event.cols, event.rows)
    })
  )
  unsubs.push(
    window.api.runtime.onTerminalDriverChanged((event) => {
      if (!mobileStateHydrated) {
        enqueue({ kind: 'driver', event })
        return
      }
      setDriverForPty(event.ptyId, event.driver)
    })
  )
  const unsubscribeLaunchDraftResolution = window.api.runtime.onNativeChatLaunchDraftResolved?.(
    (event) => {
      applyNativeChatLaunchDraftResolved(useAppStore.getState(), {
        type: 'nativeChatLaunchDraftResolved',
        ...event
      })
    }
  )
  if (unsubscribeLaunchDraftResolution) {
    unsubs.push(unsubscribeLaunchDraftResolution)
  }
  unsubs.push(
    window.api.runtime.onBrowserDriverChanged((event) => {
      if (!browserDriversHydrated) {
        pendingBrowserDriverEvents.push(event)
        if (pendingBrowserDriverEvents.length > MAX_PENDING_MOBILE_STATE_EVENTS) {
          pendingBrowserDriverEvents.shift()
        }
        return
      }
      setDriverForBrowserPage(event.browserPageId, event.driver)
    })
  )

  unsubs.push(registerBrowserRemoteViewerIpcBridge())

  // These pages are paired-client renders of this runtime’s own workspaces; remote focus must not drop them or their unguarded hydration.
  let clientHostedRowsHydrated = false
  const pendingClientHostedRowEvents: ClientHostedBrowserRowsEvent[] = []
  const settleClientHostedRowHydration = (): void => {
    clientHostedRowsHydrated = true
    for (const event of pendingClientHostedRowEvents) {
      applyClientHostedBrowserRows(event)
    }
    pendingClientHostedRowEvents.length = 0
  }
  unsubs.push(
    window.api.runtime.onClientHostedBrowserRowsChanged((event) => {
      // Subscribe/buffer before snapshot reads so in-flight page creations cannot be overwritten by older snapshots.
      if (!clientHostedRowsHydrated) {
        pendingClientHostedRowEvents.push(event)
        while (pendingClientHostedRowEvents.length > MAX_PENDING_MOBILE_STATE_EVENTS) {
          pendingClientHostedRowEvents.shift()
        }
        return
      }
      applyClientHostedBrowserRows(event)
    })
  )
  void window.api.runtime
    .getClientHostedBrowserRows()
    .then((events) => {
      if (disposed) {
        return
      }
      hydrateClientHostedBrowserRows(events)
      settleClientHostedRowHydration()
    })
    .catch((error: unknown) => {
      if (disposed) {
        return
      }
      console.error('Failed to hydrate client-hosted browser rows:', error)
      settleClientHostedRowHydration()
    })

  let generation = 0
  const hydrateMobileState = (): void => {
    const current = ++generation
    mobileStateHydrated = false
    browserDriversHydrated = false
    pendingMobileStateEvents.length = 0
    pendingBrowserDriverEvents.length = 0
    // A late or failed browser snapshot must not delay Take back on terminals.
    const settleBrowserDrivers = (drivers?: BrowserDriverChangeEvent[]): void => {
      if (disposed || current !== generation) {
        return
      }
      if (drivers) {
        hydrateBrowserDrivers(drivers)
      }
      browserDriversHydrated = true
      for (const event of pendingBrowserDriverEvents) {
        setDriverForBrowserPage(event.browserPageId, event.driver)
      }
      pendingBrowserDriverEvents.length = 0
    }
    void window.api.runtime
      .getBrowserDrivers()
      .then(settleBrowserDrivers)
      .catch((error: unknown) => {
        if (!disposed && current === generation) {
          console.error('Failed to hydrate mobile browser state:', error)
          settleBrowserDrivers()
        }
      })

    // Subscribed above; queued pushes replay after these. Local terminals stay on screen under any default host.
    void Promise.all([
      window.api.runtime.getTerminalFitOverrides(),
      window.api.runtime.getTerminalDrivers()
    ])
      .then(([overrides, drivers]) => {
        if (disposed || current !== generation) {
          return
        }
        hydrateOverrides(overrides)
        hydrateDrivers(drivers)
        mobileStateHydrated = true
        applyPendingMobileStateEvents()
      })
      .catch((error: unknown) => {
        if (disposed || current !== generation) {
          return
        }
        console.error('Failed to hydrate mobile terminal state:', error)
        mobileStateHydrated = true
        applyPendingMobileStateEvents()
      })
  }
  const unsubscribeReady = window.api.agentStatus?.onBackendReady?.(hydrateMobileState)
  if (unsubscribeReady) {
    unsubs.push(unsubscribeReady)
  }
  hydrateMobileState()

  return () => {
    disposed = true
    pendingBrowserDriverEvents.length = 0
    pendingMobileStateEvents.length = 0
    pendingClientHostedRowEvents.length = 0
  }
}
