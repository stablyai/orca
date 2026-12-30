import type { BrowserGuestIdleDiscardToken } from '../../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import type {
  BrowserClientPageRendererOutcome,
  BrowserClientPageRendererRequest,
  BrowserClientPageRetiredGuest
} from '../../../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import { BrowserClientPageRetainedRegistry } from './browser-client-page-retained-registry'
import type { BrowserClientPageRendererMemoryProfile } from './browser-client-page-retained-memory-profile'
import type { BrowserClientPageVisibleAttachment } from './browser-client-page-visible-attachment'
import {
  beginBrowserClientPageDiscard,
  noteBrowserClientPageMounted
} from './browser-client-page-freed-pages'
import { preserveBrowserGuestRequestedDocument } from '@/lib/browser/guest/browser-guest-metadata-cache'
import { requestBrowserGuestDiscard } from '@/lib/browser/guest/browser-guest-page-retention'

type PageKey = Pick<
  BrowserClientPageRendererRequest['page'],
  'browserPageId' | 'pageHostGeneration'
>

type RendererPageRegistry = {
  attachPage?(
    page: Pick<BrowserClientPageRendererRequest['page'], 'browserPageId' | 'pageHostGeneration'>,
    container: HTMLElement
  ): BrowserClientPageVisibleAttachment
  dispose(): void
  findAttachedWebview?(browserPageId: string): Electron.WebviewTag | null
  guestDestroyed?(webContentsId: number): void
  hasAttachedPage?(page: PageKey): boolean
  getMemoryProfile(): BrowserClientPageRendererMemoryProfile
  mountPage(
    page: BrowserClientPageRendererRequest['page'],
    restoresHistory?: boolean
  ): Promise<{ webContentsId: number }>
  rekeyPage(
    previous: BrowserClientPageRendererRequest['page'],
    next: BrowserClientPageRendererRequest['page']
  ): void
  retirePage(page: BrowserClientPageRendererRequest['page']): BrowserClientPageRetiredGuest | void
}

let activeRendererPageRegistry: RendererPageRegistry | null = null
const mountedListeners = new Set<(page: PageKey) => void>()
const inFlightClientPageDiscards = new Map<
  string,
  { webContentsId: number; promise: Promise<boolean> }
>()

export function attachBrowserClientPageToViewport(
  page: Pick<BrowserClientPageRendererRequest['page'], 'browserPageId' | 'pageHostGeneration'>,
  container: HTMLElement
): BrowserClientPageVisibleAttachment | null {
  return activeRendererPageRegistry?.attachPage?.(page, container) ?? null
}

/** The retained guest of a This-device page; these never enter the pane webview registry. */
export function findBrowserClientPageWebview(browserPageId: string): Electron.WebviewTag | null {
  return activeRendererPageRegistry?.findAttachedWebview?.(browserPageId) ?? null
}

export function hasAttachedBrowserClientPage(page: PageKey): boolean {
  return activeRendererPageRegistry?.hasAttachedPage?.(page) ?? false
}

/** Hands a hidden This-device page to main, which retires its guest while the server keeps it. */
export async function freeBrowserClientPage(
  browserPageId: string,
  webview: Electron.WebviewTag,
  webContentsId: number,
  policyToken: BrowserGuestIdleDiscardToken
): Promise<boolean> {
  if (findBrowserClientPageWebview(browserPageId) !== webview) {
    return false
  }
  const existing = inFlightClientPageDiscards.get(browserPageId)
  if (existing) {
    return existing.webContentsId === webContentsId ? existing.promise : false
  }
  const settle = beginBrowserClientPageDiscard(browserPageId)
  const entry: { webContentsId: number; promise: Promise<boolean> } = {
    webContentsId,
    promise: Promise.resolve(false)
  }
  entry.promise = (async (): Promise<boolean> => {
    let freed = false
    try {
      freed = await requestBrowserGuestDiscard(browserPageId, webview, webContentsId, policyToken)
      return freed
    } finally {
      settle(freed)
      if (inFlightClientPageDiscards.get(browserPageId) === entry) {
        inFlightClientPageDiscards.delete(browserPageId)
      }
    }
  })()
  inFlightClientPageDiscards.set(browserPageId, entry)
  return entry.promise
}

/** Asks main to remake a page Memory Saver freed and calls back once that guest is mounted again. */
export function wakeBrowserClientPage(
  page: PageKey,
  onMounted: () => void,
  onUnavailable: () => void,
  options?: { freedOnly?: boolean }
): () => void {
  let active = true
  let wakeSettled = false
  const stop = (): void => {
    active = false
    mountedListeners.delete(listener)
  }
  const completeMount = (preserveRequestedDocument: boolean): void => {
    stop()
    if (preserveRequestedDocument) {
      const webview = activeRendererPageRegistry?.findAttachedWebview?.(page.browserPageId)
      if (webview) {
        preserveBrowserGuestRequestedDocument(webview)
      }
    }
    onMounted()
  }
  const listener = (mounted: PageKey): void => {
    // Wait for wakeClientPage to resolve so main finishes registration, binding, and reopen first.
    if (
      active &&
      wakeSettled &&
      mounted.browserPageId === page.browserPageId &&
      mounted.pageHostGeneration === page.pageHostGeneration
    ) {
      completeMount(false)
    }
  }
  mountedListeners.add(listener)
  void (
    window.api?.browser.wakeClientPage?.({
      browserPageId: page.browserPageId,
      pageHostGeneration: page.pageHostGeneration,
      ...(options?.freedOnly ? { freedOnly: true } : {})
    }) ?? Promise.resolve(false)
  )
    .catch(() => false)
    .then((woken) => {
      if (!active) {
        return
      }
      wakeSettled = true
      if (activeRendererPageRegistry?.hasAttachedPage?.(page)) {
        completeMount(woken)
      } else {
        onUnavailable()
      }
    })
  return stop
}

type RendererRequestSubscriber = (
  callback: (
    request: BrowserClientPageRendererRequest
  ) => BrowserClientPageRendererOutcome | Promise<BrowserClientPageRendererOutcome>
) => () => void

export type BrowserClientPageRendererInstallation = {
  dispose(): void
  getMemoryProfile(): BrowserClientPageRendererMemoryProfile
}

export function installBrowserClientPageRenderer(
  options: {
    document?: Document
    registry?: RendererPageRegistry
    subscribe?: RendererRequestSubscriber
  } = {}
): BrowserClientPageRendererInstallation | null {
  if (
    typeof window !== 'undefined' &&
    (window as unknown as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__ === true
  ) {
    return null
  }
  const browser = typeof window === 'undefined' ? undefined : window.api?.browser
  const subscribe = options.subscribe ?? browser?.onClientPageRendererRequest
  if (typeof subscribe !== 'function') {
    return null
  }
  const registry =
    options.registry ??
    new BrowserClientPageRetainedRegistry({
      document: options.document ?? document,
      onPageMounted: (page) => {
        noteBrowserClientPageMounted(page.browserPageId)
        for (const listener of mountedListeners) {
          listener(page)
        }
      }
    })
  const unsubscribe = subscribe((request) => handleRequest(registry, request))
  const unsubscribeDestroyed = browser?.onClientPageGuestDestroyed?.((id) =>
    registry.guestDestroyed?.(id)
  )
  activeRendererPageRegistry = registry
  let disposed = false
  return {
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      unsubscribe()
      unsubscribeDestroyed?.()
      if (activeRendererPageRegistry === registry) {
        activeRendererPageRegistry = null
      }
      registry.dispose()
    },
    getMemoryProfile: () => registry.getMemoryProfile()
  }
}

async function handleRequest(
  registry: RendererPageRegistry,
  request: BrowserClientPageRendererRequest
): Promise<BrowserClientPageRendererOutcome> {
  try {
    if (request.type === 'mountPage') {
      const mounted = await registry.mountPage(request.page, request.restoresHistory)
      return { type: 'mounted', webContentsId: mounted.webContentsId }
    }
    if (request.type === 'rekeyPage') {
      registry.rekeyPage(request.page, request.nextPage)
      return { type: 'rekeyed' }
    }
    const guest = registry.retirePage(request.page)
    return guest ? { type: 'retired', guest } : { type: 'retired' }
  } catch (error) {
    return { type: 'failed', errorCode: rendererErrorCode(error) }
  }
}

function rendererErrorCode(error: unknown): string {
  return error instanceof Error && /^browser_client_page_renderer_[a-z_]+$/.test(error.message)
    ? error.message
    : 'browser_client_page_renderer_operation_failed'
}
