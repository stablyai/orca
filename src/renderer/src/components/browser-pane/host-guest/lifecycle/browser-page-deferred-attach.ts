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
import { prepareKagiPrivateInitialNavigation } from '@/lib/kagi-private-initial-navigation'
import { normalizeBrowserGuestSrc } from '../../../../../../shared/browser/extensions/browser-extension-url'
import { redactKagiSessionToken } from '../../../../../../shared/browser/navigation/browser-url'

type AttachFailure = {
  partition: string
  reason?: BrowserPageAttachFailureReason
  requestedUrl?: string
  retry?: boolean
}
export const failedBrowserPageAttachments = new Map<string, AttachFailure>()
const issuedMarkers = new WeakMap<Electron.WebviewTag, { marker: string; requestedUrl?: string }>()
const attachHandlersByWebview = new WeakMap<
  Electron.WebviewTag,
  { failAttach: (failure: AttachFailure) => void; restoring: () => void }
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
    attachHandlersByWebview.get(webview)?.failAttach(failure)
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

export function bindBrowserPageDeferredAttachHandlers(
  webview: Electron.WebviewTag,
  recovery: BrowserPageGuestRecovery,
  onRestoring: () => void
): { failAttach: (failure: AttachFailure) => void; unbind: () => void } {
  ensureMainAttachFailedSubscription()
  let observer: MutationObserver | undefined
  const restoring = (): void => {
    // A replacement guest's recovery deadline must not interrupt the profile restore.
    recovery.finish()
    onRestoring()
  }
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
  const handlers = { failAttach, restoring }
  attachHandlersByWebview.set(webview, handlers)
  if (webview.dataset.orcaAttachWaiting === 'restoring') {
    restoring()
  }
  return {
    failAttach,
    unbind: () => {
      observer?.disconnect()
      if (attachHandlersByWebview.get(webview) === handlers) {
        attachHandlersByWebview.delete(webview)
      }
    }
  }
}

/**
 * Attaches a new tab's page once main answers, which it does when the page's profile has started
 * its extensions. A slow cookie restore keeps this webview waiting across workspace switches.
 * An address entered meanwhile is the one the page opens with.
 */
export function startBrowserPageDeferredAttach({
  webview,
  browserTabId,
  initialUrl,
  readModelUrl,
  lastKnownWebviewUrlRef,
  requestedUrl,
  retry = false
}: {
  webview: Electron.WebviewTag
  browserTabId: string
  initialUrl: string
  readModelUrl: () => string
  lastKnownWebviewUrlRef: MutableRefObject<string | null>
  requestedUrl?: string
  retry?: boolean
}): void {
  ensureMainAttachFailedSubscription()
  webview.dataset.orcaAttachWaiting = 'true'
  const partition = webview.getAttribute('partition') ?? ''
  const current = (): boolean =>
    webviewRegistry.get(browserTabId) === webview && webview.getAttribute('partition') === partition
  const prepare = async (url: string, first: boolean) => {
    const request = prepareKagiPrivateInitialNavigation(
      browserTabId,
      requestedUrl ?? readModelUrl(),
      url,
      partition
    )
    const result = await window.api.browser.preparePageAttach({
      browserPageId: browserTabId,
      partition,
      url: request.url,
      requested: Boolean(requestedUrl),
      ...(first ? (retry ? { retry: true } : {}) : { waited: true })
    })
    if (typeof result === 'string' && current()) {
      request.consume?.()
    }
    return result
  }
  const prepareLatest = async (): Promise<void> => {
    let first = true
    while (current()) {
      const marker = await prepare(requestedUrl ?? initialUrl, first)
      if (!current()) {
        return
      }
      const pending = typeof marker !== 'string'
      if (pending) {
        webview.dataset.orcaAttachWaiting = 'restoring'
        attachHandlersByWebview.get(webview)?.restoring()
        const ready = await window.api.browser.waitForPageRestore(marker.pendingRestore)
        if (!current()) {
          return
        }
        if (!ready) {
          notifyWebviewAttachFailure(browserTabId, webview, undefined, requestedUrl)
          return
        }
      }
      const queued = webview.dataset.orcaAttachRequestedUrl
      const latest = queued ?? normalizeBrowserGuestSrc(readModelUrl())
      if (latest && (queued || latest !== (requestedUrl ?? initialUrl))) {
        requestedUrl = latest
        delete webview.dataset.orcaAttachRequestedUrl
        lastKnownWebviewUrlRef.current = redactKagiSessionToken(requestedUrl)
      } else if (!pending) {
        issuedMarkers.set(webview, { marker, requestedUrl })
        delete webview.dataset.orcaAttachWaiting
        if (webview.isConnected) {
          issueBrowserGuestNavigation(webview, () => {
            webview.src = marker
          })
        } else {
          webview.dataset.orcaAttachMarker = marker
        }
        return
      }
      // A pending marker never ran extension setup, so only skip that wait after a real marker.
      first = pending
    }
  }
  void prepareLatest().catch((error: unknown) => {
    if (!current()) {
      return
    }
    notifyWebviewAttachFailure(
      browserTabId,
      webview,
      browserPageAttachFailureReason(error),
      requestedUrl
    )
  })
}

/** No guest to drive or validate until its session and extensions are ready. */
export function isBrowserPageAttachWaiting(webview: Electron.WebviewTag): boolean {
  const waiting = webview.dataset.orcaAttachWaiting
  return waiting === 'true' || waiting === 'restoring'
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
