import { reportBrowserGuestVisibility } from '../browser-guest-activity'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { refreshBrowserGuestMetadata } from '../metadata/browser-guest-metadata-cache'
import type { BrowserPageAttachFailureReason } from '../../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { redactKagiSessionToken } from '../../../../../../shared/browser/navigation/browser-url'
import type {
  BrowserLoadError,
  BrowserViewportPresetId
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { findWorkspace } from '@/store/slices/browser/pages/browser-page-records'
import {
  BROWSER_GUEST_RECOVERY_ERROR_CODE,
  createBrowserPageGuestRecovery,
  type BrowserPageGuestRecovery
} from '../recovery/browser-page-guest-recovery'
import {
  isBrowserGuestDiscardPending,
  markBrowserPageExplicitAttachRetry,
  registeredWebContentsIds,
  webviewRegistry
} from '../webview-registry'
import { replacePersistentWebview } from '../browser-webview-disposal'
import { browserPageExists } from '../../describe-page/browser-page-load-error'
import { reapplyBrowserPageViewportOnLoad } from '../viewport/browser-page-viewport-load-reapply'
import type {
  BrowserPageRecoveryNavigationValidation,
  BrowserTabPageState
} from '../../describe-page/browser-page-types'
import { isBrowserPageAttachWaiting } from './browser-page-deferred-attach'

export type BrowserPageWebviewGuestSessionArgs = {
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

function recoveryFailureDescription(reason?: BrowserPageAttachFailureReason): string {
  if (!reason) {
    return translate(
      'browser.guestRecovery.failed',
      'The browser page stopped unexpectedly. Retry to restore it.'
    )
  }
  const message = translate(
    'browser.cookieImport.errors.readFailed',
    'Could not read {{browser}} cookies.',
    {
      browser: 'Orca'
    }
  )
  const guidance =
    reason === 'keychain_locked'
      ? translate(
          'hostCopy.antigravityKeychainUnanswered',
          "The keychain didn't answer. Unlock it and try again."
        )
      : [
          translate('settings.breadcrumb.settings', 'Settings'),
          translate('auto.components.settings.Settings.c46215ea03', 'Browser'),
          translate('browser.profileCookieClear.action', 'Clear cookies…')
        ].join(' → ')
  return `${message} ${guidance}`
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
  const readWebContentsId = (): number | null => {
    try {
      return webview.getWebContentsId()
    } catch {
      return null
    }
  }
  const ownsWebview = (): boolean =>
    !guestRecovery.isDisposed() &&
    webviewRef.current === webview &&
    webviewRegistry.get(browserTabId) === webview
  const ownsGuest = (webContentsId: number | null): boolean =>
    webContentsId !== null && ownsWebview() && readWebContentsId() === webContentsId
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
    if (activeLoadFailureRef.current?.code !== BROWSER_GUEST_RECOVERY_ERROR_CODE) {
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
      let webContentsId: number
      try {
        webContentsId = webview.getWebContentsId()
      } catch {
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
    onExplicitRetry: () => markBrowserPageExplicitAttachRetry(browserTabId),
    onReplacementReady: () => setGuestRecoveryGeneration((generation) => generation + 1),
    onRecoveryFailed: (reason) => {
      const loadError = {
        code: BROWSER_GUEST_RECOVERY_ERROR_CODE,
        description: recoveryFailureDescription(reason),
        validatedUrl: redactKagiSessionToken(
          browserTabUrlRef.current || addressBarValueRef.current || 'about:blank'
        )
      }
      activeLoadFailureRef.current = loadError
      onUpdatePageStateRef.current(browserTabId, { loading: false, loadError })
    },
    onRecoverySucceeded: clearGuestRecoveryError
  })

  const handleDidAttach = (): void => {
    // Why: register at attach since cert failures can precede dom-ready; the dom-ready path stays an idempotent fallback.
    const webContentsId = readWebContentsId()
    void registerGuest(webContentsId).then((registered) => {
      if (!ownsGuest(webContentsId)) {
        return
      }
      if (registered === true) {
        guestRecovery.confirmRegistration()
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
    let liveWebContentsId: number | null = null
    try {
      liveWebContentsId = webview.getWebContentsId()
    } catch {
      // Why: the guest can detach between dom-ready and registration.
    }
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
    guestRecovery,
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
