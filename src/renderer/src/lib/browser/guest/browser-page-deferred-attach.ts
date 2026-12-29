import type { MutableRefObject } from 'react'
import {
  browserPageAttachFailureReason,
  type BrowserPageAttachFailureReason
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import * as guestMetadata from './browser-guest-metadata-cache'
import type { BrowserPageGuestRecovery } from './browser-page-guest-recovery'
import { webviewRegistry } from './webview-registry'
import {
  discardKagiPrivateInitialNavigation,
  prepareKagiPrivateInitialNavigation
} from '@/lib/kagi-private-initial-navigation'
import * as ref from '@/lib/browser/navigation/browser-page-initial-referrer'
import { normalizeBrowserGuestSrc } from '../../../../../shared/browser/extensions/browser-extension-url'
import { redactKagiSessionToken } from '../../../../../shared/browser/navigation/browser-url'

type AttachFailure = {
  webContentsId?: number
  partition: string
  reason?: BrowserPageAttachFailureReason
  requestedUrl?: string
  retry?: boolean
  failureRevision?: number
}
export const failedBrowserPageAttachments = new Map<string, AttachFailure>()
const issuedMarkers = new WeakMap<Electron.WebviewTag, { marker: string; requestedUrl?: string }>()
const attachHandlersByWebview = new WeakMap<
  Electron.WebviewTag,
  { failAttach: (failure: AttachFailure) => void; setAttachLoading: (loading: boolean) => void }
>()
let attachFailedSubscriptionInstalled = false

export function markBrowserPageExplicitAttachRetry(id: string, webview: Electron.WebviewTag): void {
  const failure = failedBrowserPageAttachments.get(id)
  if (failure && failure.partition === webview.getAttribute('partition')) {
    failure.retry = true
    failure.requestedUrl = webview.dataset.orcaAttachRequestedUrl ?? failure.requestedUrl
  }
}

function notifyWebviewAttachFailure(
  pageId: string,
  webview: Electron.WebviewTag,
  reason?: BrowserPageAttachFailureReason,
  requestedUrl?: string,
  webContentsId?: number
): void {
  if (webviewRegistry.get(pageId) !== webview) {
    return
  }
  pendingAttaches.delete(webview)
  const failure = {
    webContentsId,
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
  } else {
    attachHandlersByWebview.get(webview)?.setAttachLoading(false)
  }
}

function ensureMainAttachFailedSubscription(): void {
  const subscribe = globalThis.window?.api?.browser?.onPageAttachFailed
  if (attachFailedSubscriptionInstalled || typeof subscribe !== 'function') {
    return
  }
  attachFailedSubscriptionInstalled = true
  subscribe(({ browserPageId, attachToken, webContentsId, reason }) => {
    const webview = webviewRegistry.get(browserPageId)
    const issued = webview && issuedMarkers.get(webview)
    if (!webview || issued?.marker !== `data:text/html,orca-browser-attach-${attachToken}`) {
      return
    }
    // The marker still identifies a guest whose ID isn't readable during attach.
    const liveId = webview.isConnected ? guestMetadata.readBrowserGuestId(webview) : null
    if (webContentsId !== undefined && liveId !== null && liveId !== webContentsId) {
      return
    }
    issuedMarkers.delete(webview)
    // After marker issuance the address bar writes directly to src, even while main holds the load.
    const { src } = webview
    const url = src && src !== issued.marker ? redactKagiSessionToken(src) : null
    const requestedUrl = (url && normalizeBrowserGuestSrc(url)) || issued.requestedUrl
    notifyWebviewAttachFailure(browserPageId, webview, reason, requestedUrl, webContentsId)
  })
}

export function observeBrowserPageAttachRecovery(
  pageId: string,
  webview: Electron.WebviewTag,
  recovered: () => void
): (() => void) | undefined {
  const failure = failedBrowserPageAttachments.get(pageId)
  if (failure?.webContentsId === undefined) {
    return
  }
  return guestMetadata.subscribeBrowserGuestMetadata(pageId, webview, (state) => {
    if (
      !state ||
      state.webContentsId !== failure.webContentsId ||
      state.loading ||
      state.revision === failure.failureRevision ||
      webviewRegistry.get(pageId) !== webview ||
      failedBrowserPageAttachments.get(pageId) !== failure ||
      failure.partition !== webview.getAttribute('partition') ||
      failure.retry
    ) {
      return
    }
    const settled = state.kind === 'stop' || state.kind === 'snapshot'
    if (state.errorPage || state.loadError || state.hasCertificateFailure) {
      // Both Retry controls need the recovery error. Rebinding replays this same revision.
      failure.failureRevision = state.revision
      attachHandlersByWebview.get(webview)?.failAttach(failure)
    } else if (settled && state.navigationRevision && state.url) {
      failedBrowserPageAttachments.delete(pageId)
      delete webview.dataset.orcaAttachWaiting
      recovered()
    }
  })
}

export function bindBrowserPageDeferredAttachHandlers(
  webview: Electron.WebviewTag,
  recovery: BrowserPageGuestRecovery,
  setAttachLoading: (loading: boolean) => void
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
  const handlers = { failAttach, setAttachLoading }
  attachHandlersByWebview.set(webview, handlers)
  if (webview.dataset.orcaAttachWaiting === 'true') {
    setAttachLoading(true)
  }
  return {
    failAttach,
    unbind: () => {
      observer?.disconnect()
      if (attachHandlersByWebview.get(webview) === handlers) {
        attachHandlersByWebview.delete(webview)
        if (webview.dataset.orcaAttachWaiting === 'true') {
          setAttachLoading(false)
        }
      }
    }
  }
}

type DeferredAttach = {
  webview: Electron.WebviewTag
  browserTabId: string
  initialUrl: string
  readModelUrl: () => string
  lastKnownWebviewUrlRef: MutableRefObject<string | null>
  requestedUrl?: string
  retry?: boolean
}
const pendingAttaches = new WeakMap<Electron.WebviewTag, DeferredAttach>()

export function stopDeferredAttach(webview: Electron.WebviewTag): boolean {
  const pending = pendingAttaches.get(webview)
  if (!pending) {
    return false
  }
  webview.dataset.orcaAttachWaiting = 'stopped'
  delete webview.dataset.orcaAttachRequestedUrl
  delete webview.dataset.orcaAttachPending
  discardKagiPrivateInitialNavigation(pending.browserTabId)
  ref.discardBrowserPageInitialReferrer(pending.browserTabId)
  attachHandlersByWebview.get(webview)?.setAttachLoading(false)
  return true
}

export function restartStoppedAttach(webview: Electron.WebviewTag, url: string): boolean {
  const pending = pendingAttaches.get(webview)
  if (!pending || webview.dataset.orcaAttachWaiting !== 'stopped') {
    return false
  }
  const requestedUrl = normalizeBrowserGuestSrc(url) === pending.initialUrl ? undefined : url
  startBrowserPageDeferredAttach({ ...pending, requestedUrl, retry: true })
  return true
}

/** A parked webview keeps waiting for its profile, using the latest address when it attaches. */
export function startBrowserPageDeferredAttach(args: DeferredAttach): void {
  const { webview, browserTabId, initialUrl, readModelUrl, lastKnownWebviewUrlRef, retry } = args
  let { requestedUrl } = args
  pendingAttaches.set(webview, args)
  ensureMainAttachFailedSubscription()
  webview.dataset.orcaAttachPending = 'true'
  webview.dataset.orcaAttachWaiting = 'true'
  attachHandlersByWebview.get(webview)?.setAttachLoading(true)
  const partition = webview.getAttribute('partition') ?? ''
  const current = (): boolean =>
    pendingAttaches.get(webview) === args &&
    webview.dataset.orcaAttachWaiting !== 'stopped' &&
    webviewRegistry.get(browserTabId) === webview &&
    webview.getAttribute('partition') === partition
  const prepareLatest = async (): Promise<void> => {
    let first = true
    while (current()) {
      const modelUrl = readModelUrl()
      const request = prepareKagiPrivateInitialNavigation(
        browserTabId,
        requestedUrl ?? modelUrl,
        requestedUrl ?? initialUrl,
        partition
      )
      const pendingRef = ref.prepareBrowserPageInitialReferrer(
        browserTabId,
        requestedUrl ? null : modelUrl
      )
      const marker = await window.api.browser.preparePageAttach({
        browserPageId: browserTabId,
        partition,
        url: request.url,
        requested: Boolean(requestedUrl),
        referrerToken: pendingRef?.token,
        ...(first ? (retry ? { retry: true } : {}) : { waited: true })
      })
      if (!current()) {
        return
      }
      const pending = typeof marker !== 'string'
      if (pending) {
        const ready = await window.api.browser.waitForPageRestore(marker.pendingRestore)
        if (!current()) {
          return
        }
        if (!ready) {
          notifyWebviewAttachFailure(browserTabId, webview, undefined, requestedUrl)
          return
        }
      } else {
        request.consume?.()
        pendingRef?.consume()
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
        attachHandlersByWebview.get(webview)?.setAttachLoading(false)
        webview.dataset.orcaAttachMarker = marker
        if (webview.isConnected) {
          resumeParkedBrowserPageAttach(webview)
        }
        pendingAttaches.delete(webview)
        return
      }
      // A pending marker never ran extension setup, so only skip that wait after a real marker.
      first = pending
    }
  }
  void prepareLatest().catch((error: unknown) => {
    if (current()) {
      notifyWebviewAttachFailure(
        browserTabId,
        webview,
        browserPageAttachFailureReason(error),
        requestedUrl
      )
    }
  })
}

/** No guest to drive or validate until its session and extensions are ready. */
export const isBrowserPageAttachWaiting = (webview: Electron.WebviewTag): boolean =>
  ['true', 'stopped'].includes(webview.dataset.orcaAttachWaiting ?? '')

/** A tab remounted after its wait ended while it was out of the document attaches now. */
export function resumeParkedBrowserPageAttach(webview: Electron.WebviewTag): void {
  const marker = webview.dataset.orcaAttachMarker
  delete webview.dataset.orcaAttachMarker
  if (marker) {
    guestMetadata.issueBrowserGuestNavigation(webview, () => void (webview.src = marker))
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
    ;(args.isRendererRecoveryPending ? args.onRecoverRenderer : args.onValidateAfterResume)()
  }
}

/** Attached while parked: its first load may have finished with no listener bound to see it. */
export function settleParkedBrowserPageAttach(webview: Electron.WebviewTag): void {
  if (webview.dataset.orcaAttachPending) {
    try {
      if (!webview.isLoading()) {
        delete webview.dataset.orcaAttachPending
      }
    } catch {}
  }
}
