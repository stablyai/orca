import { watchBrowserHostPixelRatio } from './browser-host-pixel-ratio'
import { isBrowserPagePlacedOnThisDesktop } from '@/store/slices/browser/hosts/browser-host-state'
import {
  acceptBrowserGuestMetadata,
  clearBrowserGuestMetadata
} from '@/lib/browser/guest/browser-guest-metadata-cache'
import { rememberLiveBrowserUrl } from '@/lib/browser/navigation/live-browser-url-registry'
import { findVisibleBrowserLinkTarget } from '@/lib/browser/navigation/visible-browser-link-target'
import { openUrlInTabBesideBrowserPage } from '@/lib/browser/palette/browser-page-tab-opening'
import {
  isClientHostedBrowserSourcePage,
  openClientHostedUrlBesideBrowserPage
} from '@/lib/browser/palette/open-client-hosted-link-beside-page'
import { redactKagiSessionToken } from '../../../../../shared/browser/navigation/browser-url'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getLocalFloatingBrowserPageIds } from '@/app-shell/ipc-events/mobile-driver/mobile-driver-ipc-bridge'
import { appStoreActions } from '@/store/actions'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { BrowserHistoryEdit } from '#shared/workspace-session/browser-history-edit'
import { useAppStore } from '@/store/index'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import {
  acquireBrowserAutomationVisibility,
  releaseBrowserAutomationVisibility
} from '@/store/slices/browser/pages/browser-automation-visibility-store'
import { acquireBrowserAutomationBootstrapLease } from './browser-automation-bootstrap-lease'
import { listenForBrowserLoadStalls } from '@/components/browser-pane/navigate/use-browser-load-stall-status'
import { markBrowserPageOpenedByPage } from '@/components/browser-pane/host-guest/lifecycle/browser-page-window-close'
import { setBrowserPageScreencastViewportSize } from '@/lib/browser/guest/browser-page-viewport'
import { mirrorBrowserAgentViewports } from '@/components/browser-pane/assemble-chrome/viewport/browser-viewport-preset-apply'
import { handleScreencastViewportApplied } from '@/lib/browser/guest/browser-page-viewport-box-sizing'
import {
  beginAgentInputFocusGuard,
  clearAgentInputFocusGuards,
  endAgentInputFocusGuard,
  watchUserComposition
} from '@/components/browser-pane/host-guest/input/agent-input-focus-guard'
import {
  setBrowserAgentPageActive,
  showBrowserAgentCursor
} from '@/lib/browser/agent-activity/browser-agent-activity-state'
import { registerBrowserPasskeyRequestIpcBridge } from '@/components/browser-pane/assemble-chrome/feedback/browser-passkey-request-state'
import { registerBrowserSignInImportOfferIpcBridge } from '@/components/browser-pane/assemble-chrome/feedback/browser-sign-in-import-offer-state'

/** Client-hosted webview events originate in this desktop even for remote workspaces; runtime-active guards would incorrectly drop them. */
function isClientHostedBrowserPage(browserPageId: string): boolean {
  const handle = useAppStore.getState().remoteBrowserPageHandlesByPageId[browserPageId]
  return handle ? isBrowserPagePlacedOnThisDesktop(handle) : false
}

/** Local floating pages stay hosted in this desktop even while viewing a remote server. */
function isLocalFloatingBrowserPage(browserPageId: string): boolean {
  return getLocalFloatingBrowserPageIds().has(browserPageId)
}

/** One automation-visibility lease per page while main reports it held; repeats are ignored. */
function createMainOwnedPaintHolds(): {
  set: (browserPageId: string, held: boolean) => void
  releaseAll: () => void
} {
  const tokens = new Map<string, string>()
  return {
    set: (browserPageId, held) => {
      const token = tokens.get(browserPageId)
      if (held && !token) {
        tokens.set(browserPageId, acquireBrowserAutomationVisibility(browserPageId))
      } else if (!held && token) {
        tokens.delete(browserPageId)
        releaseBrowserAutomationVisibility(token)
      }
    },
    // A dead hold cannot release later; clear it now so the page cannot remain drawn indefinitely.
    releaseAll: () => {
      for (const token of tokens.values()) {
        releaseBrowserAutomationVisibility(token)
      }
      tokens.clear()
    }
  }
}

export function registerBrowserStateIpcBridge(
  unsubs: (() => void)[],
  isRuntimeEnvironmentActive: () => boolean
): void {
  unsubs.push(
    window.api.ui.onFullscreenChanged((isFullScreen) => {
      useAppStore.getState().setIsFullScreen(isFullScreen)
    })
  )
  unsubs.push(
    window.api.browser.onGuestLoadFailed(({ browserPageId, loadError }) => {
      if (isRuntimeEnvironmentActive() && !isLocalFloatingBrowserPage(browserPageId)) {
        return
      }
      useAppStore.getState().updateBrowserPageState(browserPageId, {
        loading: false,
        loadError
      })
    })
  )
  const pendingHistory: BrowserHistoryEdit[] = []
  const unsubscribeHistoryEdits = window.api.session?.onBrowserHistoryEdited?.((edit) => {
    if (useAppStore.getState().startupSessionHydrated) {
      appStoreActions.applyBrowserHistoryEdit(edit)
      return
    }
    // The startup snapshot can predate a peer edit. Replay edits in order once it is installed.
    pendingHistory.push(edit)
    if (pendingHistory.length === 1) {
      const stop = subscribeAppStoreKeys(['startupSessionHydrated'], () => {
        if (useAppStore.getState().startupSessionHydrated) {
          stop()
          pendingHistory.splice(0).forEach(appStoreActions.applyBrowserHistoryEdit)
        }
      })
      unsubs.push(stop)
    }
  })
  if (unsubscribeHistoryEdits) {
    unsubs.push(unsubscribeHistoryEdits)
  }
  const unsubscribeMetadata = window.api.browser.onGuestMetadata?.(acceptBrowserGuestMetadata)
  if (unsubscribeMetadata) {
    unsubs.push(() => {
      unsubscribeMetadata()
      clearBrowserGuestMetadata()
    })
  }
  const unsubscribeCertificateFailure = window.api.browser.onCertificateFailureChanged?.(
    ({ browserPageId, failure }) => {
      if (
        isRuntimeEnvironmentActive() &&
        !isClientHostedBrowserPage(browserPageId) &&
        !isLocalFloatingBrowserPage(browserPageId)
      ) {
        return
      }
      useAppStore.getState().setBrowserPageCertificateFailure(browserPageId, failure)
    }
  )
  if (unsubscribeCertificateFailure) {
    unsubs.push(unsubscribeCertificateFailure)
  }
  // Why no runtime guard: only guests in this process report, including client-hosted remote tabs.
  registerBrowserPasskeyRequestIpcBridge(unsubs)
  registerBrowserSignInImportOfferIpcBridge(unsubs)
  unsubs.push(listenForBrowserLoadStalls())
  // Why no runtime guard: only guests in this process report, and streamed pages have none here.
  const unsubscribeAudioState = window.api.browser.onAudioStateChanged?.(
    ({ browserPageId, audible }) => {
      const store = useAppStore.getState()
      store.setBrowserPageAudible(browserPageId, audible)
      // Why: main reports each newly registered guest, and a new guest (eviction, crash) starts unmuted.
      const page = findPage(store.browserPagesByWorkspace, browserPageId)
      const tabId = page?.workspaceId
      if (tabId && store.browserAudioMutedTabIds[tabId]) {
        void window.api.browser.setPageAudioMuted({
          browserPageId,
          muted: true,
          browserTabId: tabId,
          worktreeId: page.worktreeId
        })
      }
    }
  )
  if (unsubscribeAudioState) {
    unsubs.push(unsubscribeAudioState)
  }
  // A paired viewer's mute lands in this window's tab state, so the strip and the published row agree.
  const unsubscribeAudioMuted = window.api.browser.onAudioMutedChanged?.(
    ({ browserPageId, muted }) => {
      const store = useAppStore.getState()
      const tabId = findPage(store.browserPagesByWorkspace, browserPageId)?.workspaceId
      if (tabId) {
        store.setBrowserTabAudioMuted(tabId, muted)
      }
    }
  )
  if (unsubscribeAudioMuted) {
    unsubs.push(unsubscribeAudioMuted)
  }
  unsubs.push(
    window.api.browser.onNavigationUpdate(({ browserPageId, url, title }) => {
      if (isRuntimeEnvironmentActive() && !isLocalFloatingBrowserPage(browserPageId)) {
        return
      }
      const store = useAppStore.getState()
      // The redacted live registry must precede the raw persisted store update.
      rememberLiveBrowserUrl(browserPageId, redactKagiSessionToken(url))
      const existing = findPage(store.browserPagesByWorkspace, browserPageId)
      if (existing && existing.url === url && existing.title === title && !existing.loading) {
        return
      }
      if (!existing || existing.url !== url) {
        store.setBrowserPageUrl(browserPageId, url)
      }
      store.updateBrowserPageState(browserPageId, { title, loading: false })
    })
  )
  unsubs.push(
    window.api.browser.onActivateView(({ worktreeId, browserPageId }) => {
      acquireBrowserAutomationBootstrapLease(worktreeId, browserPageId, {
        floatingOnly: isRuntimeEnvironmentActive()
      })
    })
  )
  // Why: main owns capture holds and sends each page's first hold and last release; no reply is awaited.
  const capturePaintHolds = createMainOwnedPaintHolds()
  const unsubscribeCapturePaintHold = window.api.browser.onCapturePaintHold?.(
    ({ browserPageId, held }) => capturePaintHolds.set(browserPageId, held)
  )
  if (unsubscribeCapturePaintHold) {
    unsubs.push(() => {
      unsubscribeCapturePaintHold()
      capturePaintHolds.releaseAll()
    })
  }
  unsubs.push(mirrorBrowserAgentViewports(), watchBrowserHostPixelRatio())
  const unsubScreencast = window.api.browser.onScreencastViewportApplied?.((event) =>
    handleScreencastViewportApplied(event, setBrowserPageScreencastViewportSize, (token) =>
      window.api.browser.screencastViewportReady?.(token)
    )
  )
  if (unsubScreencast) {
    unsubs.push(unsubScreencast)
  }
  const unsubscribeAgentInputFocusGuard = window.api.browser.onAgentInputFocusGuard?.(
    ({ browserPageId, token, active }) => {
      if (active) {
        const answer = beginAgentInputFocusGuard(browserPageId, token)
        window.api.browser.agentInputFocusGuardReady(token, answer === 'composing')
      } else {
        endAgentInputFocusGuard(token)
      }
    }
  )
  if (unsubscribeAgentInputFocusGuard) {
    const unwatchUserComposition = watchUserComposition()
    unsubs.push(() => {
      unsubscribeAgentInputFocusGuard()
      unwatchUserComposition()
      clearAgentInputFocusGuards()
    })
  }
  // Why: the bootstrap lease is fixed at creation; an agent's page in a hidden worktree must keep drawing while it drives it.
  const agentActivityPaintHolds = createMainOwnedPaintHolds()
  const unsubscribeAgentActivity = window.api.browser.onAgentActivity?.(
    ({ browserPageId, worktreeId, active, controllerHostLabel, agentSessionId }) => {
      setBrowserAgentPageActive(
        browserPageId,
        active,
        worktreeId,
        controllerHostLabel,
        agentSessionId
      )
      agentActivityPaintHolds.set(browserPageId, active)
    }
  )
  if (unsubscribeAgentActivity) {
    unsubs.push(() => {
      unsubscribeAgentActivity()
      agentActivityPaintHolds.releaseAll()
    })
  }
  const unsubscribeAgentCursor = window.api.browser.onAgentCursor?.((event) => {
    // Main waits for this answer, so a page nobody can see answers at once.
    if (!showBrowserAgentCursor(event) && event.awaitsArrival) {
      window.api.browser.agentCursorArrived(event.sequence)
    }
  })
  if (unsubscribeAgentCursor) {
    unsubs.push(unsubscribeAgentCursor)
  }
  unsubs.push(
    window.api.browser.onPaneFocus(({ worktreeId, browserPageId }) => {
      if (isRuntimeEnvironmentActive()) {
        return
      }
      const store = useAppStore.getState()
      const targetWorktreeId = worktreeId ?? store.activeWorktreeId
      if (targetWorktreeId) {
        store.focusBrowserTabInWorktree(targetWorktreeId, browserPageId)
      }
    })
  )
  unsubs.push(
    // Why no runtime guard: only guests in this process ask, so SSH-routed pages in a server-owned workspace open here too.
    window.api.browser.onOpenLinkInOrcaTab(({ browserPageId, url, activate, referrerToken }) => {
      const store = useAppStore.getState()
      const sourcePage = Object.values(store.browserPagesByWorkspace)
        .flat()
        .find((page) => page.id === browserPageId)
      if (!sourcePage) {
        return
      }
      // Client-hosted guests live on this desktop, so a paired worktree must not drop their popups.
      if (isClientHostedBrowserSourcePage(browserPageId)) {
        openClientHostedUrlBesideBrowserPage({
          sourcePageId: browserPageId,
          worktreeId: sourcePage.worktreeId,
          url,
          activate: activate ?? true,
          onOpened: markBrowserPageOpenedByPage
        })
        return
      }
      const placement = findVisibleBrowserLinkTarget(store, sourcePage.worktreeId)
      const openedPageId = openUrlInTabBesideBrowserPage({
        sourcePageId: browserPageId,
        worktreeId: sourcePage.worktreeId,
        url,
        activate: activate ?? true,
        placement,
        referrerToken
      })
      if (openedPageId) {
        markBrowserPageOpenedByPage(openedPageId)
        if (placement && activate !== false) {
          store.focusGroup(sourcePage.worktreeId, placement.targetGroupId)
        }
      }
    })
  )
  unsubs.push(
    window.api.browser.onSessionProfilesChanged(() => {
      void useAppStore.getState().fetchBrowserSessionProfiles(LOCAL_EXECUTION_HOST_ID)
    })
  )
}
