import { reportBrowserGuestVisibility } from '@/lib/browser/guest/browser-guest-activity'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import {
  readBrowserGuestId,
  refreshBrowserGuestMetadata
} from '@/lib/browser/guest/browser-guest-metadata-cache'
import { PINNED_WEBSITES_OWNER_ID } from '#shared/browser/pinned-websites'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import type {
  BrowserLoadError,
  BrowserViewportPresetId
} from '#shared/browser/workspaces/browser-workspace-types'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { hasCompleteBrowserProfilesForHost } from '@/store/slices/browser/hosts/browser-host-state'
import { findWorkspace } from '@/store/slices/browser/pages/browser-page-records'
import {
  BROWSER_GUEST_RECOVERY_ERROR_CODE,
  createBrowserPageGuestRecovery,
  type BrowserPageGuestRecovery
} from '@/lib/browser/guest/browser-page-guest-recovery'
import {
  isBrowserGuestDiscardPending,
  registeredWebContentsIds,
  webviewRegistry
} from '@/lib/browser/guest/webview-registry'
import { replacePersistentWebview } from '@/lib/browser/guest/browser-webview-disposal'
import {
  browserPageExists,
  describeBrowserPageAttachFailure,
  isConfirmedRemovedLocalBrowserProfile
} from '../../describe-page/browser-page-load-error'
import { reapplyBrowserPageViewportOnLoad } from '../viewport/browser-page-viewport-load-reapply'
import type {
  BrowserPageRecoveryNavigationValidation,
  BrowserTabPageState
} from '../../describe-page/browser-page-types'
import {
  failedBrowserPageAttachments,
  isBrowserPageAttachWaiting,
  markBrowserPageExplicitAttachRetry,
  observeBrowserPageAttachRecovery
} from '@/lib/browser/guest/browser-page-deferred-attach'

type BrowserPageWebviewGuestSessionArgs = {
  webview: Electron.WebviewTag
  browserTabId: string
  workspaceId: string
  worktreeId: string
  sessionProfileId: string | null
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  isPaintableRef: MutableRefObject<boolean>
  guestRecoveryPendingRef: MutableRefObject<boolean>
  browserTabUrlRef: MutableRefObject<string>
  addressBarValueRef: MutableRefObject<string>
  activeLoadFailureRef: MutableRefObject<BrowserLoadError | null>
  recoveryNavigationValidationRef: MutableRefObject<BrowserPageRecoveryNavigationValidation | null>
  keepAddressBarFocusRef: MutableRefObject<boolean>
  viewportPresetIdRef: MutableRefObject<BrowserViewportPresetId | null>
  onUpdatePageStateRef: MutableRefObject<(tabId: string, updates: BrowserTabPageState) => void>
  setGuestRecoveryGeneration: Dispatch<SetStateAction<number>>
  focusAddressBarNow: () => boolean
  syncBrowserAnnotationViewportBridge: () => void
}

export type BrowserPageWebviewGuestSession = {
  guestRecovery: BrowserPageGuestRecovery
  handleDidAttach: () => void
  handleDomReady: () => void
  handleGuestDestroyed: () => void
}

export function createBrowserPageWebviewGuestSession({
  webview,
  browserTabId,
  workspaceId,
  worktreeId,
  sessionProfileId,
  webviewRef,
  isPaintableRef,
  guestRecoveryPendingRef,
  browserTabUrlRef,
  addressBarValueRef,
  activeLoadFailureRef,
  recoveryNavigationValidationRef,
  keepAddressBarFocusRef,
  viewportPresetIdRef,
  onUpdatePageStateRef,
  setGuestRecoveryGeneration,
  focusAddressBarNow,
  syncBrowserAnnotationViewportBridge
}: BrowserPageWebviewGuestSessionArgs): BrowserPageWebviewGuestSession {
  let registrationInFlight: {
    webContentsId: number
    promise: Promise<boolean | null>
  } | null = null
  let stopObservingAttach: (() => void) | undefined
  const ownsWebview = (): boolean =>
    !guestRecovery.isDisposed() &&
    webviewRef.current === webview &&
    webviewRegistry.get(browserTabId) === webview
  const ownsGuest = (webContentsId: number | null): boolean =>
    webContentsId !== null && ownsWebview() && readBrowserGuestId(webview) === webContentsId
  const registerGuest = (webContentsId: number | null): Promise<boolean | null> => {
    if (webContentsId === null || !ownsGuest(webContentsId)) {
      return Promise.resolve(null)
    }
    if (registrationInFlight?.webContentsId === webContentsId) {
      return registrationInFlight.promise
    }
    const promise = window.api.browser
      .registerGuest({
        browserPageId: browserTabId,
        workspaceId,
        worktreeId,
        sessionProfileId,
        webContentsId
      })
      .then((registered) => {
        if (!ownsGuest(webContentsId)) {
          return null
        }
        if (registered) {
          registeredWebContentsIds.set(browserTabId, webContentsId)
          reportBrowserGuestVisibility(browserTabId)
          publishActiveBrowserPageIfCurrent(browserTabId)
          return true
        }
        return null
      })
      // Why: registration rejection can be an attach-policy race; only validation of an identified guest proves loss.
      .catch(() => null)
      .finally(() => {
        if (registrationInFlight?.promise === promise) {
          registrationInFlight = null
        }
      })
    registrationInFlight = { webContentsId, promise }
    return promise
  }

  const clearGuestRecoveryError = (): void => {
    if (
      activeLoadFailureRef.current?.code !== BROWSER_GUEST_RECOVERY_ERROR_CODE ||
      failedBrowserPageAttachments.get(browserTabId)?.partition ===
        webview.getAttribute('partition')
    ) {
      return
    }
    activeLoadFailureRef.current = null
    onUpdatePageStateRef.current(browserTabId, { loading: false, loadError: null })
    refreshBrowserGuestMetadata(browserTabId, webview)
  }

  const guestRecovery = createBrowserPageGuestRecovery({
    webview,
    browserPageExists: () => browserPageExists(browserTabId),
    // A page still waiting for its profile's extensions has no guest yet; that is not a crash.
    shouldValidate: () => isPaintableRef.current && !isBrowserPageAttachWaiting(webview),
    isCurrentWebview: () => webviewRef.current === webview,
    isPending: () => guestRecoveryPendingRef.current,
    setPending: (pending) => {
      guestRecoveryPendingRef.current = pending
    },
    validateRegistration: async () => {
      // Budget eviction can remove a hidden guest while its pane stays mounted.
      if (!webview.isConnected) {
        return false
      }
      const webContentsId = readBrowserGuestId(webview)
      if (webContentsId === null) {
        // Why: a reused webview can remount before dom-ready; only an identified guest can be declared missing.
        return null
      }
      if (registeredWebContentsIds.get(browserTabId) !== webContentsId) {
        return registerGuest(webContentsId)
      }
      const registered = await window.api.browser.isGuestRegistered({
        browserPageId: browserTabId,
        webContentsId
      })
      if (!ownsGuest(webContentsId)) {
        return null
      }
      if (registered) {
        return true
      }
      const repaired = await window.api.browser.repairGuestRegistration({
        browserPageId: browserTabId,
        workspaceId,
        worktreeId,
        sessionProfileId,
        webContentsId
      })
      if (repaired && ownsGuest(webContentsId)) {
        reportBrowserGuestVisibility(browserTabId)
      }
      return ownsGuest(webContentsId) ? repaired : null
    },
    replaceGuest: () => replacePersistentWebview(browserTabId),
    onExplicitRetry: () => {
      markBrowserPageExplicitAttachRetry(browserTabId, webview)
      if (
        sessionProfileId &&
        sessionProfileId !== 'default' &&
        !hasCompleteBrowserProfilesForHost(useAppStore.getState(), LOCAL_EXECUTION_HOST_ID)
      ) {
        void useAppStore.getState().fetchBrowserSessionProfiles(LOCAL_EXECUTION_HOST_ID)
      }
    },
    onReplacementReady: () => setGuestRecoveryGeneration((generation) => generation + 1),
    onRecoveryFailed: (reason) => {
      const partition = webview.getAttribute('partition')
      const state = useAppStore.getState()
      const localProfiles = state.browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID]
      const profile = reason
        ? localProfiles?.find((candidate) => candidate.partition === partition)
        : undefined
      const loadError = {
        code: BROWSER_GUEST_RECOVERY_ERROR_CODE,
        description: reason
          ? describeBrowserPageAttachFailure(reason, profile, {
              isPinnedWebsite: worktreeId === PINNED_WEBSITES_OWNER_ID,
              removedProfile: isConfirmedRemovedLocalBrowserProfile({
                reason,
                sessionProfileId,
                partition,
                localProfiles,
                localProfilesComplete: hasCompleteBrowserProfilesForHost(
                  state,
                  LOCAL_EXECUTION_HOST_ID
                )
              })
            })
          : translate(
              'browser.guestRecovery.failed',
              'The browser page stopped unexpectedly. Retry to restore it.'
            ),
        validatedUrl: redactKagiSessionToken(
          browserTabUrlRef.current || addressBarValueRef.current || 'about:blank'
        )
      }
      activeLoadFailureRef.current = loadError
      onUpdatePageStateRef.current(browserTabId, { loading: false, loadError })
      stopObservingAttach?.()
      stopObservingAttach = observeBrowserPageAttachRecovery(browserTabId, webview, () => {
        clearGuestRecoveryError()
        // Rebind the same guest with a fresh recovery controller after failAttach required replacement.
        setGuestRecoveryGeneration((generation) => generation + 1)
      })
    },
    onRecoverySucceeded: clearGuestRecoveryError
  })

  const handleDidAttach = (): void => {
    // Why: register at attach since cert failures can precede dom-ready; the dom-ready path stays an idempotent fallback.
    const webContentsId = readBrowserGuestId(webview)
    void registerGuest(webContentsId).then((registered) => {
      if (!ownsGuest(webContentsId)) {
        return
      }
      if (registered === true) {
        guestRecovery.confirmRegistration()
        clearGuestRecoveryError()
      }
      syncBrowserAnnotationViewportBridge()
    })
  }

  const handleDomReady = (): void => {
    const validateRecoveryAfterNavigation =
      recoveryNavigationValidationRef.current?.committed === true
    if (validateRecoveryAfterNavigation) {
      recoveryNavigationValidationRef.current = null
    }
    const liveWebContentsId = readBrowserGuestId(webview)
    const queuedAnnotationViewportBridgeSync =
      liveWebContentsId === null || registeredWebContentsIds.get(browserTabId) !== liveWebContentsId
    if (queuedAnnotationViewportBridgeSync) {
      void registerGuest(liveWebContentsId).then((registered) => {
        // Why: an unreadable ID has no owner to fence; validation must still retry until it reads.
        if (liveWebContentsId === null ? !ownsWebview() : !ownsGuest(liveWebContentsId)) {
          return
        }
        const completedRecovery = guestRecovery.finish()
        if (registered === true) {
          guestRecovery.confirmRegistration()
          clearGuestRecoveryError()
        }
        if (registered === null || completedRecovery || validateRecoveryAfterNavigation) {
          guestRecovery.validateAfterResume()
        }
        syncBrowserAnnotationViewportBridge()
      })
    } else {
      const completedRecovery = guestRecovery.finish()
      if (completedRecovery || validateRecoveryAfterNavigation) {
        guestRecovery.validateAfterResume()
      }
    }
    if (keepAddressBarFocusRef.current) {
      focusAddressBarNow()
    }
    if (!queuedAnnotationViewportBridgeSync) {
      syncBrowserAnnotationViewportBridge()
    }
    reapplyBrowserPageViewportOnLoad(browserTabId, viewportPresetIdRef.current)
  }

  const handleGuestDestroyed = (): void => {
    // Guest close or detach races can destroy without render-process-gone; recover only while still connected, excluding intentional teardown.
    if (webview.isConnected && !isBrowserGuestDiscardPending(webview)) {
      guestRecovery.recoverRenderer()
    }
  }

  return {
    guestRecovery: {
      ...guestRecovery,
      dispose: () => {
        stopObservingAttach?.()
        guestRecovery.dispose()
      }
    },
    handleDidAttach,
    handleDomReady,
    handleGuestDestroyed
  }
}

// Why: a page restored at launch is active without any focus action, so main would not learn it.
function publishActiveBrowserPageIfCurrent(browserPageId: string): void {
  const state = useAppStore.getState()
  const workspace = state.activeBrowserTabId
    ? findWorkspace(state.browserTabsByWorktree, state.activeBrowserTabId)
    : null
  if (workspace?.activePageId === browserPageId) {
    window.api.browser.notifyActiveTabChanged({ browserPageId }).catch(() => {})
  }
}
