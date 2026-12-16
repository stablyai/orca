import type { BrowserGuestIdleDiscardToken } from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { clearLiveBrowserUrl } from '../describe-page/live-browser-url-registry'
import { retireBrowserGuestMetadata } from './metadata/browser-guest-metadata-cache'
import { releaseBrowserPageMount } from './retention/browser-page-mount-admission'
import { requestBrowserGuestDiscard } from './browser-guest-page-retention'
import {
  registerBrowserGuestActivity,
  unregisterBrowserGuestActivity,
  invalidateBrowserGuestActivity
} from './browser-guest-activity'
import {
  acquireWebviewsDragPassthrough,
  isWebviewDragPassthroughActive,
  registerWebviewDragPassthroughSurface
} from './drag/webview-drag-passthrough'

// Keep guest coordination outside React to break the store/slices → components → store cleanup cycle.
export const webviewRegistry = new Map<string, Electron.WebviewTag>()
export const registeredWebContentsIds = new Map<string, number>()
export const BROWSER_GUEST_DISCARDED = 'orca-browser-guest-discarded'
export const BROWSER_GUEST_LOST_DURING_DISCARD = 'orca-browser-guest-lost-during-discard'
const pendingDiscards = new WeakSet<Electron.WebviewTag>()

export type BrowserWebviewMemoryProfile = {
  browserWebviewCount: number
  registeredBrowserGuestCount: number
}

const DRAG_LISTENER_KEY = '__orcaBrowserPaneDragListeners'
let dragListenersAttached = false
// Retained client-page hosts are not registry webviews but still need native drags to pass through them.
let dragListenerRetainers = 0
let nativeDragPassthroughRelease: (() => void) | null = null
const dragPassthroughPreviousPointerEvents = new Map<Electron.WebviewTag, string>()
const rendererRecoveryPendingPageIds = new Set<string>()
const explicitAttachRetryPageIds = new Set<string>()
const webviewLifecycleListeners = new Map<
  string,
  {
    webview: Electron.WebviewTag
    onRendererGone: EventListener
    onRendererReady: EventListener
    onGuestDestroyed: EventListener
  }
>()

type DragListenerRegistry = {
  dragstart: () => void
  dragend: () => void
  drop: () => void
  pointerdown: () => void
  pointermove: () => void
}

function getListenerHost(): (Window & { [DRAG_LISTENER_KEY]?: DragListenerRegistry }) | null {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return null
  }
  return window as Window & { [DRAG_LISTENER_KEY]?: DragListenerRegistry }
}

function removeDragListeners(): void {
  const listenerHost = getListenerHost()
  const existingListeners = listenerHost?.[DRAG_LISTENER_KEY]
  if (!listenerHost || !existingListeners) {
    return
  }
  window.removeEventListener('dragstart', existingListeners.dragstart, true)
  window.removeEventListener('dragend', existingListeners.dragend, true)
  window.removeEventListener('drop', existingListeners.drop, true)
  window.removeEventListener('pointerdown', existingListeners.pointerdown, true)
  window.removeEventListener('pointermove', existingListeners.pointermove, true)
  delete listenerHost[DRAG_LISTENER_KEY]
  dragListenersAttached = false
  nativeDragPassthroughRelease?.()
  nativeDragPassthroughRelease = null
}

function ensureDragListeners(): void {
  const listenerHost = getListenerHost()
  if (!listenerHost) {
    return
  }
  if (dragListenersAttached && listenerHost[DRAG_LISTENER_KEY]) {
    return
  }
  removeDragListeners()

  const dragstart = (): void => setWebviewsDragPassthrough(true)
  const dragend = (): void => setWebviewsDragPassthrough(false)
  const drop = (): void => setWebviewsDragPassthrough(false)
  // Cancelled dragstart emits no dragend/drop; a pointer event proves the native drag is over and releases passthrough.
  const pointerdown = (): void => setWebviewsDragPassthrough(false)
  const pointermove = (): void => setWebviewsDragPassthrough(false)

  window.addEventListener('dragstart', dragstart, true)
  window.addEventListener('dragend', dragend, true)
  window.addEventListener('drop', drop, true)
  window.addEventListener('pointerdown', pointerdown, true)
  window.addEventListener('pointermove', pointermove, true)
  // Attach global drag listeners only while guests exist.
  listenerHost[DRAG_LISTENER_KEY] = { dragstart, dragend, drop, pointerdown, pointermove }
  dragListenersAttached = true
}

export function hasLiveBrowserGuest(browserPageId: string): boolean {
  return webviewRegistry.has(browserPageId)
}

export function getBrowserWebviewMemoryProfile(): BrowserWebviewMemoryProfile {
  return {
    browserWebviewCount: webviewRegistry.size,
    registeredBrowserGuestCount: registeredWebContentsIds.size
  }
}

function applyWebviewsDragPassthrough(passthrough: boolean): void {
  for (const webview of webviewRegistry.values()) {
    if (passthrough) {
      if (!dragPassthroughPreviousPointerEvents.has(webview)) {
        dragPassthroughPreviousPointerEvents.set(webview, webview.style.pointerEvents)
      }
      webview.style.pointerEvents = 'none'
      continue
    }

    const previous = dragPassthroughPreviousPointerEvents.get(webview)
    if (previous !== undefined) {
      webview.style.pointerEvents = previous
      dragPassthroughPreviousPointerEvents.delete(webview)
    }
  }
}

registerWebviewDragPassthroughSurface(applyWebviewsDragPassthrough)

export function setWebviewsDragPassthrough(passthrough: boolean): void {
  if (passthrough) {
    if (!nativeDragPassthroughRelease) {
      nativeDragPassthroughRelease = acquireWebviewsDragPassthrough({ nativeDrag: true })
    }
    return
  }

  nativeDragPassthroughRelease?.()
  nativeDragPassthroughRelease = null
}

function applyCurrentDragPassthroughToWebview(webview: Electron.WebviewTag): void {
  if (!isWebviewDragPassthroughActive()) {
    return
  }
  if (!dragPassthroughPreviousPointerEvents.has(webview)) {
    dragPassthroughPreviousPointerEvents.set(webview, webview.style.pointerEvents)
  }
  webview.style.pointerEvents = 'none'
}

function markRendererRecoveryPending(browserTabId: string): void {
  rendererRecoveryPendingPageIds.add(browserTabId)
  invalidateBrowserGuestActivity(browserTabId)
}

export function registerPersistentWebview(
  browserTabId: string,
  webview: Electron.WebviewTag
): void {
  const previousListeners = webviewLifecycleListeners.get(browserTabId)
  if (previousListeners) {
    previousListeners.webview.removeEventListener(
      'render-process-gone',
      previousListeners.onRendererGone
    )
    previousListeners.webview.removeEventListener('dom-ready', previousListeners.onRendererReady)
    previousListeners.webview.removeEventListener('destroyed', previousListeners.onGuestDestroyed)
  }
  const onRendererGone = (): void => markRendererRecoveryPending(browserTabId)
  const onRendererReady = (): void => {
    rendererRecoveryPendingPageIds.delete(browserTabId)
    invalidateBrowserGuestActivity(browserTabId)
  }
  const onGuestDestroyed = (): void => {
    if (webview.isConnected && !pendingDiscards.has(webview)) {
      onRendererGone()
    }
  }
  webview.addEventListener('render-process-gone', onRendererGone)
  webview.addEventListener('dom-ready', onRendererReady)
  webview.addEventListener('destroyed', onGuestDestroyed)
  webviewLifecycleListeners.set(browserTabId, {
    webview,
    onRendererGone,
    onRendererReady,
    onGuestDestroyed
  })
  webviewRegistry.set(browserTabId, webview)
  registerBrowserGuestActivity(browserTabId, webview)
  applyCurrentDragPassthroughToWebview(webview)
  ensureDragListeners()
}

export function unregisterPersistentWebview(browserTabId: string): void {
  const webview = webviewRegistry.get(browserTabId)
  const lifecycleListeners = webviewLifecycleListeners.get(browserTabId)
  if (lifecycleListeners) {
    lifecycleListeners.webview.removeEventListener(
      'render-process-gone',
      lifecycleListeners.onRendererGone
    )
    lifecycleListeners.webview.removeEventListener('dom-ready', lifecycleListeners.onRendererReady)
    lifecycleListeners.webview.removeEventListener('destroyed', lifecycleListeners.onGuestDestroyed)
    webviewLifecycleListeners.delete(browserTabId)
  }
  rendererRecoveryPendingPageIds.delete(browserTabId)
  if (webview) {
    dragPassthroughPreviousPointerEvents.delete(webview)
  }
  webviewRegistry.delete(browserTabId)
  unregisterBrowserGuestActivity(browserTabId)
  if (webviewRegistry.size === 0 && dragListenerRetainers === 0) {
    removeDragListeners()
  }
}

/** Keep native-drag passthrough listening for a guest host outside this registry. */
export function retainWebviewDragListeners(): () => void {
  dragListenerRetainers += 1
  ensureDragListeners()
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    dragListenerRetainers -= 1
    if (webviewRegistry.size === 0 && dragListenerRetainers === 0) {
      removeDragListeners()
    }
  }
}

export function isBrowserPageRendererRecoveryPending(browserTabId: string): boolean {
  return rendererRecoveryPendingPageIds.has(browserTabId)
}

/** Carries a one-shot explicit Retry intent across persistent webview replacement. */
export function markBrowserPageExplicitAttachRetry(browserTabId: string): void {
  explicitAttachRetryPageIds.add(browserTabId)
}

export function consumeBrowserPageExplicitAttachRetry(browserTabId: string): boolean {
  return explicitAttachRetryPageIds.delete(browserTabId)
}

export function isBrowserGuestDiscardPending(webview: Electron.WebviewTag): boolean {
  return pendingDiscards.has(webview)
}

function moveFocusToRendererIfWebviewOwnsFocus(webview: Electron.WebviewTag): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return false
  }
  const activeElement = document.activeElement as HTMLElement | null
  if (!activeElement) {
    return false
  }
  // Blur before hiding/removal so macOS cannot reactivate the previously frontmost app.
  if (webview === activeElement || webview.contains(activeElement)) {
    activeElement.blur?.()
    window.focus()
    return true
  }
  return false
}

export function moveFocusToRendererBeforeFocusedWebviewHidden(): void {
  for (const webview of webviewRegistry.values()) {
    if (moveFocusToRendererIfWebviewOwnsFocus(webview)) {
      return
    }
  }
}

export function moveFocusToRendererBeforeWebviewDetach(webview: Electron.WebviewTag): void {
  moveFocusToRendererIfWebviewOwnsFocus(webview)
}

/** Main runs the native beforeunload check before destroying the guest and committing history. */
export async function discardPersistentWebview(
  browserTabId: string,
  webview: Electron.WebviewTag,
  webContentsId: number,
  policyToken?: BrowserGuestIdleDiscardToken
): Promise<boolean> {
  if (
    webviewRegistry.get(browserTabId) !== webview ||
    webview.getWebContentsId() !== webContentsId ||
    pendingDiscards.has(webview)
  ) {
    return false
  }
  pendingDiscards.add(webview)
  const reserved = await requestBrowserGuestDiscard(
    browserTabId,
    webview,
    webContentsId,
    policyToken,
    () => {
      if (webview.isConnected && webviewRegistry.get(browserTabId) === webview) {
        markRendererRecoveryPending(browserTabId)
        webview.dispatchEvent(new Event(BROWSER_GUEST_LOST_DURING_DISCARD))
      }
    }
  ).finally(() => {
    pendingDiscards.delete(webview)
  })
  if (!reserved) {
    return false
  }
  try {
    retireBrowserGuestMetadata(webview, webContentsId)
  } catch {
    // Metadata subscribers cannot prevent the native guest terminal.
  }
  webview.remove()
  if (webviewRegistry.get(browserTabId) === webview) {
    unregisterPersistentWebview(browserTabId)
    registeredWebContentsIds.delete(browserTabId)
    clearLiveBrowserUrl(browserTabId)
    releaseBrowserPageMount(browserTabId)
    webview.dispatchEvent(new Event(BROWSER_GUEST_DISCARDED))
  }
  void window.api.browser
    .acknowledgeGuestRemoval({ browserPageId: browserTabId, webContentsId })
    .catch(() => {})
  return true
}
