import type { MutableRefObject } from 'react'
import {
  browserPageAttachFailureReason,
  type BrowserPageAttachFailureReason
} from '../../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import type { BrowserSessionProfile } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { translate } from '@/i18n/i18n'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { issueBrowserGuestNavigation } from '../metadata/browser-guest-metadata-cache'
import type { BrowserPageGuestRecovery } from '../recovery/browser-page-guest-recovery'
import { webviewRegistry } from '../webview-registry'
import { takeKagiPrivateInitialNavigation } from '@/lib/kagi-private-initial-navigation'
import { redactKagiSessionToken } from '../../../../../../shared/browser/navigation/browser-url'

type AttachFailure = {
  partition: string
  reason?: BrowserPageAttachFailureReason
  requestedUrl?: string
  retry?: boolean
}
export const failedBrowserPageAttachments = new Map<string, AttachFailure>()
const issuedMarkers = new WeakMap<Electron.WebviewTag, { marker: string; requestedUrl?: string }>()
const failureHandlersByWebview = new WeakMap<
  Electron.WebviewTag,
  (failure: AttachFailure) => void
>()
let attachFailedSubscriptionInstalled = false

export function describeBrowserPageAttachFailure(
  reason: BrowserPageAttachFailureReason,
  profile?: BrowserSessionProfile
): string {
  const message =
    reason === 'cookies_incomplete'
      ? translate('auto.App.12e77cf12b', 'Session restore failed')
      : translate('browser.cookieImport.errors.readFailed', 'Could not read {{browser}} cookies.', {
          browser: 'Orca'
        })
  if (reason === 'keychain_locked') {
    const unlock = translate(
      'hostCopy.antigravityKeychainUnanswered',
      "The keychain didn't answer. Unlock it and try again."
    )
    return `${message} ${unlock}`
  }
  const steps = [
    translate('settings.breadcrumb.settings', 'Settings'),
    translate('auto.components.settings.Settings.c46215ea03', 'Browser'),
    translate('auto.components.settings.BrowserPane.bc44903d30', 'Session & cookies'),
    ...(profile ? [translateBrowserSessionProfileLabel(profile.label, profile.id)] : []),
    translate('browser.profileCookieClear.action', 'Clear cookies…')
  ]
  return `${message} · ${steps.join(' → ')}`
}

export function markBrowserPageExplicitAttachRetry(
  pageId: string,
  webview: Electron.WebviewTag
): void {
  const failure = failedBrowserPageAttachments.get(pageId)
  if (failure && failure.partition === webview.getAttribute('partition')) {
    failure.retry = true
    failure.requestedUrl = webview.dataset.orcaAttachRequestedUrl ?? failure.requestedUrl
  }
}

function notifyWebviewAttachFailure(
  pageId: string,
  webview: Electron.WebviewTag,
  reason?: BrowserPageAttachFailureReason,
  requestedUrl?: string
): void {
  if (webviewRegistry.get(pageId) !== webview) {
    return
  }
  const failure = {
    partition: webview.getAttribute('partition') ?? '',
    reason,
    requestedUrl: webview.dataset.orcaAttachRequestedUrl ?? requestedUrl
  }
  delete webview.dataset.orcaAttachWaiting
  delete webview.dataset.orcaAttachRequestedUrl
  delete webview.dataset.orcaAttachPending
  delete webview.dataset.orcaAttachMarker
  failedBrowserPageAttachments.set(pageId, failure)
  if (webview.isConnected) {
    failureHandlersByWebview.get(webview)?.(failure)
  }
}

function ensureMainAttachFailedSubscription(): void {
  if (attachFailedSubscriptionInstalled || typeof window === 'undefined') {
    return
  }
  const subscribe = window.api?.browser?.onPageAttachFailed
  if (typeof subscribe !== 'function') {
    return
  }
  attachFailedSubscriptionInstalled = true
  subscribe(({ browserPageId, attachToken, webContentsId, reason }) => {
    const webview = webviewRegistry.get(browserPageId)
    const issued = webview && issuedMarkers.get(webview)
    if (!webview || issued?.marker !== `data:text/html,orca-browser-attach-${attachToken}`) {
      return
    }
    if (webContentsId !== undefined && webview.isConnected) {
      try {
        if (webview.getWebContentsId() !== webContentsId) {
          return
        }
      } catch {
        // The marker still identifies this guest while Electron finishes attaching it.
      }
    }
    issuedMarkers.delete(webview)
    notifyWebviewAttachFailure(browserPageId, webview, reason, issued.requestedUrl)
  })
}

export function bindBrowserPageDeferredAttachFailureHandler(
  webview: Electron.WebviewTag,
  recovery: BrowserPageGuestRecovery
): { failAttach: (failure: AttachFailure) => void; unbind: () => void } {
  ensureMainAttachFailedSubscription()
  let observer: MutationObserver | undefined
  const failAttach = ({ reason }: AttachFailure): void => {
    // Queue address-bar URLs like a pending attach, but keep the Retry action available.
    webview.dataset.orcaAttachWaiting = 'failed'
    observer ??= new MutationObserver(() => {
      if (webview.dataset.orcaAttachRequestedUrl) {
        recovery.retryRecovery()
      }
    })
    observer.observe(webview, { attributeFilter: ['data-orca-attach-requested-url'] })
    recovery.failAttach(reason)
  }
  failureHandlersByWebview.set(webview, failAttach)
  return {
    failAttach,
    unbind: () => {
      observer?.disconnect()
      if (failureHandlersByWebview.get(webview) === failAttach) {
        failureHandlersByWebview.delete(webview)
      }
    }
  }
}

/**
 * Attaches a new tab's page once main answers, which it does when the page's profile has started
 * its extensions: until then there is no guest, so nothing can make a request an extension loading
 * would drop, and Stop and Reload have nothing to act on (at most 5 s). An address entered
 * meanwhile is the one the page opens with.
 */
export function startBrowserPageDeferredAttach({
  webview,
  browserTabId,
  initialUrl,
  lastKnownWebviewUrlRef,
  requestedUrl,
  retry = false
}: {
  webview: Electron.WebviewTag
  browserTabId: string
  initialUrl: string
  lastKnownWebviewUrlRef: MutableRefObject<string | null>
  requestedUrl?: string
  retry?: boolean
}): void {
  ensureMainAttachFailedSubscription()
  webview.dataset.orcaAttachWaiting = 'true'
  const prepare = (url: string, first: boolean): Promise<string> =>
    window.api.browser.preparePageAttach({
      browserPageId: browserTabId,
      partition: webview.getAttribute('partition') ?? '',
      url,
      requested: Boolean(requestedUrl),
      ...(first ? (retry ? { retry: true } : {}) : { waited: true })
    })
  // The first answer ends the page's one wait, so a newer address entered meanwhile opens at once.
  const prepareLatest = async (): Promise<string> => {
    let marker = await prepare(initialUrl, true)
    while (webview.dataset.orcaAttachRequestedUrl && webview.isConnected) {
      requestedUrl = webview.dataset.orcaAttachRequestedUrl
      delete webview.dataset.orcaAttachRequestedUrl
      lastKnownWebviewUrlRef.current = redactKagiSessionToken(requestedUrl)
      marker = await prepare(
        takeKagiPrivateInitialNavigation(browserTabId, requestedUrl, requestedUrl),
        false
      )
    }
    delete webview.dataset.orcaAttachRequestedUrl
    return marker
  }
  void prepareLatest()
    .then((marker) => {
      issuedMarkers.set(webview, { marker, requestedUrl })
      delete webview.dataset.orcaAttachWaiting
      // Why not the component's ref: a workspace switch remounts this tab onto the same webview.
      if (webview.isConnected) {
        issueBrowserGuestNavigation(webview, () => {
          webview.src = marker
        })
      } else {
        webview.dataset.orcaAttachMarker = marker
      }
    })
    .catch((error: unknown) => {
      notifyWebviewAttachFailure(
        browserTabId,
        webview,
        browserPageAttachFailureReason(error),
        requestedUrl
      )
    })
}

/** Still waiting for its profile's extensions: no page to drive or validate yet. */
export function isBrowserPageAttachWaiting(webview: Electron.WebviewTag): boolean {
  return webview.dataset.orcaAttachWaiting === 'true'
}

/** A tab remounted after its wait ended while it was out of the document attaches now. */
export function resumeParkedBrowserPageAttach(webview: Electron.WebviewTag): void {
  const marker = webview.dataset.orcaAttachMarker
  delete webview.dataset.orcaAttachMarker
  if (marker) {
    issueBrowserGuestNavigation(webview, () => {
      webview.src = marker
    })
  }
}

/** Handles non-initial remounts: replays parked markers or settles/recovers an active guest. */
export function resumeMountedBrowserPageAttach(args: {
  webview: Electron.WebviewTag
  isPaintable: boolean
  isRendererRecoveryPending: boolean
  onRecoverRenderer: () => void
  onValidateAfterResume: () => void
}): void {
  if (args.webview.dataset.orcaAttachMarker) {
    resumeParkedBrowserPageAttach(args.webview)
  } else if (args.isPaintable && !isBrowserPageAttachWaiting(args.webview)) {
    settleParkedBrowserPageAttach(args.webview)
    if (args.isRendererRecoveryPending) {
      args.onRecoverRenderer()
    } else {
      args.onValidateAfterResume()
    }
  }
}

/** Attached while parked: its first load may have finished with no listener bound to see it. */
export function settleParkedBrowserPageAttach(webview: Electron.WebviewTag): void {
  if (!webview.dataset.orcaAttachPending) {
    return
  }
  try {
    if (!webview.isLoading()) {
      delete webview.dataset.orcaAttachPending
    }
  } catch {
    // No guest attached yet.
  }
}
