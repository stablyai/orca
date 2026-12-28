import {
  getDriverForBrowserPage,
  hydrateBrowserDrivers,
  reconcileBrowserDriversForPages,
  setDriverForBrowserPage
} from '@/runtime/browser/ownership/browser-mobile-driver-store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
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
  | {
      kind: 'browser-driver'
      event: { browserPageId: string; driver: RuntimeTerminalDriverState }
    }

const EMPTY_PAGE_ID_SET: ReadonlySet<string> = new Set()
// Key weakly on only the floating tab array so unrelated worktree page updates never invalidate it or pin closed pages.
const floatingPageIdsByTabs = new WeakMap<readonly BrowserWorkspace[], ReadonlySet<string>>()

export function getLocalFloatingBrowserPageIds(): ReadonlySet<string> {
  const tabs = useAppStore.getState().browserTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  if (!tabs || tabs.length === 0) {
    return EMPTY_PAGE_ID_SET
  }
  const cached = floatingPageIdsByTabs.get(tabs)
  if (cached) {
    return cached
  }
  const ids = new Set<string>()
  for (const workspace of tabs) {
    if (workspace.pageIds && workspace.pageIds.length > 0) {
      for (const pageId of workspace.pageIds) {
        ids.add(pageId)
      }
    } else if (workspace.activePageId) {
      ids.add(workspace.activePageId)
    } else {
      ids.add(workspace.id)
    }
  }
  floatingPageIdsByTabs.set(tabs, ids)
  return ids
}

export function registerMobileDriverIpcBridge(
  unsubs: (() => void)[],
  isRuntimeEnvironmentActive: () => boolean
): () => void {
  const startedInRemoteRuntime = isRuntimeEnvironmentActive()
  let mobileStateHydrated = false
  let floatingBrowserDriversHydrated = false
  const pendingMobileStateEvents: PendingMobileStateEvent[] = []
  const pendingFloatingBrowserDriverEvents: {
    browserPageId: string
    driver: RuntimeTerminalDriverState
  }[] = []
  let disposed = false

  const applyPendingMobileStateEvents = (): void => {
    for (const pending of pendingMobileStateEvents) {
      if (pending.kind === 'fit') {
        const { ptyId, mode, cols, rows } = pending.event
        setFitOverride(ptyId, mode, cols, rows)
      } else if (pending.kind === 'driver') {
        setDriverForPty(pending.event.ptyId, pending.event.driver)
      } else if (pending.kind === 'browser-driver') {
        setDriverForBrowserPage(pending.event.browserPageId, pending.event.driver)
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
      if (isRuntimeEnvironmentActive()) {
        return
      }
      if (!mobileStateHydrated) {
        enqueue({ kind: 'fit', event })
        return
      }
      setFitOverride(event.ptyId, event.mode, event.cols, event.rows)
    })
  )
  unsubs.push(
    window.api.runtime.onTerminalDriverChanged((event) => {
      if (isRuntimeEnvironmentActive()) {
        return
      }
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
      // Check runtime scope first so the local path pays zero floating-membership checks.
      if (
        isRuntimeEnvironmentActive() &&
        getDriverForBrowserPage(event.browserPageId).kind === 'idle' &&
        !getLocalFloatingBrowserPageIds().has(event.browserPageId)
      ) {
        return
      }
      if (startedInRemoteRuntime && !floatingBrowserDriversHydrated) {
        pendingFloatingBrowserDriverEvents.push(event)
        while (pendingFloatingBrowserDriverEvents.length > MAX_PENDING_MOBILE_STATE_EVENTS) {
          pendingFloatingBrowserDriverEvents.shift()
        }
        return
      }
      if (!mobileStateHydrated) {
        enqueue({ kind: 'browser-driver', event })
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
    pendingMobileStateEvents.length = 0
    pendingFloatingBrowserDriverEvents.length = 0
    const floatingOnly = current === 1 && startedInRemoteRuntime
    mobileStateHydrated = floatingOnly
    floatingBrowserDriversHydrated = !floatingOnly
    // Subscribe before snapshots; queued pushes replay in arrival order after all three hydrate.
    if (floatingOnly) {
      // Reconcile local floating browser drivers only when floating pages exist (zero IPC on empty floating workspace).
      if (getLocalFloatingBrowserPageIds().size === 0) {
        floatingBrowserDriversHydrated = true
      } else {
        void window.api.runtime
          .getBrowserDrivers()
          .then((browserDrivers) => {
            if (disposed || current !== generation) {
              return
            }
            reconcileBrowserDriversForPages(getLocalFloatingBrowserPageIds(), browserDrivers)
            floatingBrowserDriversHydrated = true
            for (const pending of pendingFloatingBrowserDriverEvents) {
              setDriverForBrowserPage(pending.browserPageId, pending.driver)
            }
            pendingFloatingBrowserDriverEvents.length = 0
          })
          .catch(() => {
            if (disposed || current !== generation) {
              return
            }
            floatingBrowserDriversHydrated = true
            for (const pending of pendingFloatingBrowserDriverEvents) {
              setDriverForBrowserPage(pending.browserPageId, pending.driver)
            }
            pendingFloatingBrowserDriverEvents.length = 0
          })
      }
    } else {
      void Promise.all([
        window.api.runtime.getTerminalFitOverrides(),
        window.api.runtime.getTerminalDrivers(),
        window.api.runtime.getBrowserDrivers()
      ])
        .then(([overrides, drivers, browserDrivers]) => {
          if (disposed || current !== generation) {
            return
          }
          hydrateOverrides(overrides)
          hydrateDrivers(drivers)
          hydrateBrowserDrivers(browserDrivers)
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
  }
  const unsubscribeReady = window.api.agentStatus?.onBackendReady?.(hydrateMobileState)
  if (unsubscribeReady) {
    unsubs.push(unsubscribeReady)
  }
  hydrateMobileState()

  return () => {
    disposed = true
    pendingMobileStateEvents.length = 0
    pendingClientHostedRowEvents.length = 0
  }
}
