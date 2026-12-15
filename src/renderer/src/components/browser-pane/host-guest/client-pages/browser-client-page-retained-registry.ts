import {
  disconnectBrowserClientRetainedRendererPage,
  releaseBrowserClientRetainedRendererPage,
  retireBrowserClientRetainedRendererPage
} from './browser-client-page-retained-release'
import {
  BrowserClientPageRendererIdentity,
  type BrowserClientPageRendererIdentity as RendererPageIdentity,
  type BrowserClientPageRetiredGuest
} from '../../../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import {
  createBrowserClientPageRetainedRoot,
  hasBrowserClientPageAttachedGuest,
  readBrowserClientPageAttachedGuestId
} from './browser-client-page-retained-elements'
import { createBrowserClientRetainedPage } from './browser-client-page-retained-factory'
import { browserClientPageRetainedKey } from './browser-client-page-retained-key'
import { retireBrowserGuestMetadata } from '../metadata/browser-guest-metadata-cache'
import {
  resolveBrowserClientPageRetainedLimits,
  type BrowserClientPageRetainedLimits
} from './browser-client-page-retained-limits'
import {
  forgetBrowserClientPageGuestActivity,
  trackBrowserClientPageGuestActivity
} from './browser-client-page-paint-retention'
import {
  BrowserClientPageCapacityEvictor,
  type BrowserClientPageEvictCallback
} from './browser-client-page-retained-eviction'
import { rekeyBrowserClientRetainedPage } from './browser-client-page-retained-rekey'
import {
  nextBrowserClientPageUsedOrder,
  type BrowserClientRetainedRendererPage as RetainedPage
} from './browser-client-page-retained-state'
import {
  attachBrowserClientRetainedPage,
  findBrowserClientRetainedPageForAttachment,
  findNewestAttachedBrowserClientRetainedPage,
  type BrowserClientPageVisibleAttachment
} from './browser-client-page-visible-attachment'
import {
  snapshotBrowserClientPageRendererMemoryProfile,
  type BrowserClientPageRendererMemoryProfile
} from './browser-client-page-retained-memory-profile'

export class BrowserClientPageRetainedRegistry {
  private readonly limits: BrowserClientPageRetainedLimits
  private readonly pages = new Map<string, RetainedPage>()
  private readonly partitionCounts = new Map<string, number>()
  private readonly capacityEvictor = new BrowserClientPageCapacityEvictor()
  private root: HTMLDivElement | null = null
  private disposed = false

  constructor(
    private readonly options: {
      document: Document
      createWebview?: () => Electron.WebviewTag
      onPageMounted?: (page: { browserPageId: string; pageHostGeneration: number }) => void
      evictPage?: BrowserClientPageEvictCallback
      maxPages?: number
      maxPagesPerPartition?: number
      attachTimeoutMs?: number
    }
  ) {
    this.limits = resolveBrowserClientPageRetainedLimits(options)
  }

  mountPage(candidate: RendererPageIdentity): Promise<{ webContentsId: number }> {
    let identity: RendererPageIdentity
    try {
      identity = BrowserClientPageRendererIdentity.parse(candidate)
    } catch {
      return Promise.reject(new Error('browser_client_page_renderer_identity_invalid'))
    }
    if (this.disposed) {
      return Promise.reject(new Error('browser_client_page_renderer_registry_disposed'))
    }
    const key = browserClientPageRetainedKey(identity)
    const pendingMount = this.capacityEvictor.getPendingMount(key)
    if (pendingMount) {
      return pendingMount
    }
    const existingResult = this.resolveExistingMount(key)
    if (existingResult) {
      return existingResult
    }
    const capacityError = this.capacityErrorFor(identity.partition)
    if (capacityError) {
      if (!this.options.evictPage) {
        return Promise.reject(new Error(capacityError))
      }
      return this.capacityEvictor.mountAfterEviction({
        identity,
        key,
        evictPage: this.options.evictPage,
        pages: this.pages,
        isDisposed: () => this.disposed,
        capacityErrorFor: (partition) => this.capacityErrorFor(partition),
        needsSamePartitionEviction: (partition) =>
          (this.partitionCounts.get(partition) ?? 0) >= this.limits.maxPagesPerPartition,
        resolveExistingMount: (mountKey) => this.resolveExistingMount(mountKey),
        releasePage: (page) => this.releasePage(page),
        createPageMount: (nextIdentity, mountKey) => this.createPage(nextIdentity, mountKey).mount
      })
    }
    return this.createPage(identity, key).mount
  }

  attachPage(
    identity: Pick<RendererPageIdentity, 'browserPageId' | 'pageHostGeneration'>,
    container: HTMLElement
  ): BrowserClientPageVisibleAttachment {
    const page = findBrowserClientRetainedPageForAttachment(this.pages, identity)
    return attachBrowserClientRetainedPage(page, this.pages, container)
  }

  hasAttachedPage(identity: Pick<RendererPageIdentity, 'browserPageId' | 'pageHostGeneration'>) {
    return findBrowserClientRetainedPageForAttachment(this.pages, identity)?.status === 'attached'
  }

  findAttachedWebview(browserPageId: string): Electron.WebviewTag | null {
    return findNewestAttachedBrowserClientRetainedPage(this.pages, browserPageId)?.webview ?? null
  }

  retirePage(candidate: RendererPageIdentity): BrowserClientPageRetiredGuest {
    const parsed = BrowserClientPageRendererIdentity.safeParse(candidate)
    if (!parsed.success) {
      throw new Error('browser_client_page_renderer_identity_invalid')
    }
    const key = browserClientPageRetainedKey(parsed.data)
    this.capacityEvictor.cancelPendingMount(key)
    return retireBrowserClientRetainedRendererPage(
      this.pages.get(key),
      (page) => this.disconnectPage(page),
      (page) => this.releasePage(page)
    )
  }

  rekeyPage(previousCandidate: RendererPageIdentity, nextCandidate: RendererPageIdentity): void {
    rekeyBrowserClientRetainedPage(this.pages, previousCandidate, nextCandidate, (page) =>
      this.fenceRendererLoss(page)
    )
  }

  getMemoryProfile(): BrowserClientPageRendererMemoryProfile {
    return snapshotBrowserClientPageRendererMemoryProfile(this.pages, this.partitionCounts.size)
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    for (const page of this.pages.values()) {
      if (page.status === 'attaching') {
        page.rejectMount(new Error('browser_client_page_renderer_registry_disposed'))
      }
      this.releasePage(page)
    }
    this.root?.remove()
    this.root = null
  }

  private createPage(identity: RendererPageIdentity, key: string): RetainedPage {
    const page = createBrowserClientRetainedPage({
      document: this.options.document,
      createWebview: this.options.createWebview,
      identity,
      key,
      attachTimeoutMs: this.limits.attachTimeoutMs,
      onAttached: (target) => this.observeAttachment(target),
      onReady: (target) => this.finishAttachment(target),
      onTimeout: (target) =>
        this.failAttachment(target, 'browser_client_page_renderer_attach_timeout'),
      onDestroyed: (target) => this.handleDestroyed(target),
      onRendererGone: (target) => this.fenceRendererLoss(target)
    })
    this.pages.set(key, page)
    this.partitionCounts.set(
      identity.partition,
      (this.partitionCounts.get(identity.partition) ?? 0) + 1
    )
    this.root ??= createBrowserClientPageRetainedRoot(this.options.document)
    this.root.appendChild(page.host)
    return page
  }

  private observeAttachment(page: RetainedPage): void {
    if (this.pages.get(page.key) !== page || page.status !== 'attaching') {
      return
    }
    page.attachmentObserved = true
    page.webContentsId ??= readBrowserClientPageAttachedGuestId(page.webview)
  }

  private finishAttachment(page: RetainedPage): void {
    if (this.pages.get(page.key) !== page || page.status !== 'attaching') {
      return
    }
    let webContentsId: number
    try {
      webContentsId = page.webview.getWebContentsId()
    } catch {
      return
    }
    if (!Number.isInteger(webContentsId) || webContentsId <= 0) {
      return
    }
    clearTimeout(page.attachTimer)
    page.releasePreparation()
    page.status = 'attached'
    page.webContentsId = webContentsId
    trackBrowserClientPageGuestActivity(page)
    page.resolveMount({ webContentsId })
    this.options.onPageMounted?.(page.identity)
  }

  private failAttachment(page: RetainedPage, errorCode: string): void {
    if (this.pages.get(page.key) !== page || page.status !== 'attaching') {
      return
    }
    page.releasePreparation()
    page.status = 'retiring'
    clearTimeout(page.attachTimer)
    page.rejectMount(new Error(errorCode))
    this.disconnectPage(page)
    if (
      !page.attachmentObserved &&
      page.webContentsId === null &&
      !hasBrowserClientPageAttachedGuest(page.webview)
    ) {
      this.releasePage(page)
    }
  }

  private fenceRendererLoss(page: RetainedPage): void {
    if (this.pages.get(page.key) !== page || page.status === 'retiring') {
      return
    }
    if (page.status === 'attaching') {
      page.rejectMount(new Error('browser_client_page_renderer_process_gone'))
    }
    page.releasePreparation()
    page.status = 'retiring'
    clearTimeout(page.attachTimer)
    this.disconnectPage(page)
  }

  private handleDestroyed(page: RetainedPage): void {
    if (this.pages.get(page.key) !== page) {
      return
    }
    if (page.status === 'attaching') {
      page.rejectMount(new Error('browser_client_page_renderer_guest_destroyed'))
    }
    this.releasePage(page)
  }

  private releasePage(page: RetainedPage): void {
    if (this.pages.get(page.key) !== page) {
      return
    }
    retireBrowserGuestMetadata(page.webview, page.webContentsId)
    forgetBrowserClientPageGuestActivity(page, this.pages.values())
    releaseBrowserClientRetainedRendererPage(page)
    this.pages.delete(page.key)
    const nextCount = (this.partitionCounts.get(page.identity.partition) ?? 1) - 1
    if (nextCount > 0) {
      this.partitionCounts.set(page.identity.partition, nextCount)
    } else {
      this.partitionCounts.delete(page.identity.partition)
    }
  }

  private disconnectPage(page: RetainedPage): void {
    disconnectBrowserClientRetainedRendererPage(page, this.pages.values())
  }

  private resolveExistingMount(key: string): Promise<{ webContentsId: number }> | null {
    const existing = this.pages.get(key)
    if (!existing) {
      return null
    }
    if (existing.status === 'attaching') {
      return existing.mount
    }
    if (existing.status === 'attached' && existing.webContentsId !== null) {
      if (readBrowserClientPageAttachedGuestId(existing.webview) !== existing.webContentsId) {
        this.fenceRendererLoss(existing)
        return Promise.reject(new Error('browser_client_page_renderer_process_gone'))
      }
      existing.lastUsedOrder = nextBrowserClientPageUsedOrder()
      return Promise.resolve({ webContentsId: existing.webContentsId })
    }
    // Main remounts a key only after its old guest is gone, as when Memory Saver remakes a page.
    if (hasBrowserClientPageAttachedGuest(existing.webview)) {
      return Promise.reject(new Error('browser_client_page_renderer_page_retiring'))
    }
    this.releasePage(existing)
    return null
  }

  private capacityErrorFor(
    partition: string
  ):
    | 'browser_client_page_renderer_capacity'
    | 'browser_client_page_renderer_partition_capacity'
    | null {
    if (this.pages.size >= this.limits.maxPages) {
      return 'browser_client_page_renderer_capacity'
    }
    if ((this.partitionCounts.get(partition) ?? 0) >= this.limits.maxPagesPerPartition) {
      return 'browser_client_page_renderer_partition_capacity'
    }
    return null
  }
}
