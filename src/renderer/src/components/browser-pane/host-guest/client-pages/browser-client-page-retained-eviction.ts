import type { BrowserClientPageRendererIdentity as RendererPageIdentity } from '../../../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import { isBrowserClientPageEvictable } from './browser-client-page-paint-retention'
import type { BrowserClientRetainedRendererPage as RetainedPage } from './browser-client-page-retained-state'

const MAX_EVICTION_ATTEMPTS_PER_MOUNT = 8

export type BrowserClientPageEvictionCandidate = {
  browserPageId: string
  webview: Electron.WebviewTag
  webContentsId: number
}

export type BrowserClientPageEvictCallback = (
  page: BrowserClientPageEvictionCandidate
) => Promise<boolean>

type PendingCapacityMount = {
  promise: Promise<{ webContentsId: number }>
  retired: boolean
}

function pickLeastRecentlyUsedEvictionCandidate(
  pages: ReadonlyMap<string, RetainedPage>,
  evictingKeys: ReadonlySet<string>,
  mounting: RendererPageIdentity,
  samePartitionOnly: boolean,
  tried: ReadonlySet<string>
): RetainedPage | null {
  let oldest: RetainedPage | null = null
  for (const page of pages.values()) {
    if (
      tried.has(page.key) ||
      evictingKeys.has(page.key) ||
      page.identity.browserPageId === mounting.browserPageId ||
      (samePartitionOnly && page.identity.partition !== mounting.partition) ||
      !isBrowserClientPageEvictable(page)
    ) {
      continue
    }
    if (!oldest || page.lastUsedOrder < oldest.lastUsedOrder) {
      oldest = page
    }
  }
  return oldest
}

export class BrowserClientPageCapacityEvictor {
  private readonly evictingKeys = new Set<string>()
  private readonly pendingMounts = new Map<string, PendingCapacityMount>()

  getPendingMount(key: string): Promise<{ webContentsId: number }> | null {
    const pending = this.pendingMounts.get(key)
    return pending && !pending.retired ? pending.promise : null
  }

  cancelPendingMount(key: string): void {
    const pending = this.pendingMounts.get(key)
    if (pending) {
      pending.retired = true
      this.pendingMounts.delete(key)
    }
  }

  mountAfterEviction(args: {
    identity: RendererPageIdentity
    key: string
    evictPage: BrowserClientPageEvictCallback
    pages: ReadonlyMap<string, RetainedPage>
    isDisposed: () => boolean
    capacityErrorFor: (partition: string) => string | null
    needsSamePartitionEviction: (partition: string) => boolean
    resolveExistingMount: (key: string) => Promise<{ webContentsId: number }> | null
    releasePage: (page: RetainedPage) => void
    createPageMount: (
      identity: RendererPageIdentity,
      key: string
    ) => Promise<{ webContentsId: number }>
  }): Promise<{ webContentsId: number }> {
    const state: PendingCapacityMount = {
      promise: Promise.resolve({ webContentsId: 0 }),
      retired: false
    }
    state.promise = this.run(args, state).finally(() => {
      if (this.pendingMounts.get(args.key) === state) {
        this.pendingMounts.delete(args.key)
      }
    })
    this.pendingMounts.set(args.key, state)
    return state.promise
  }

  private async run(
    args: {
      identity: RendererPageIdentity
      key: string
      evictPage: BrowserClientPageEvictCallback
      pages: ReadonlyMap<string, RetainedPage>
      isDisposed: () => boolean
      capacityErrorFor: (partition: string) => string | null
      needsSamePartitionEviction: (partition: string) => boolean
      resolveExistingMount: (key: string) => Promise<{ webContentsId: number }> | null
      releasePage: (page: RetainedPage) => void
      createPageMount: (
        identity: RendererPageIdentity,
        key: string
      ) => Promise<{ webContentsId: number }>
    },
    state: PendingCapacityMount
  ): Promise<{ webContentsId: number }> {
    const tried = new Set<string>()
    let attempts = 0
    while (attempts < MAX_EVICTION_ATTEMPTS_PER_MOUNT) {
      if (args.isDisposed()) {
        throw new Error('browser_client_page_renderer_registry_disposed')
      }
      if (state.retired) {
        throw new Error('browser_client_page_renderer_page_retired')
      }
      if (!args.capacityErrorFor(args.identity.partition)) {
        break
      }
      const candidate = pickLeastRecentlyUsedEvictionCandidate(
        args.pages,
        this.evictingKeys,
        args.identity,
        args.needsSamePartitionEviction(args.identity.partition),
        tried
      )
      if (!candidate) {
        break
      }
      tried.add(candidate.key)
      this.evictingKeys.add(candidate.key)
      attempts += 1
      let evicted = false
      try {
        evicted = await args.evictPage({
          browserPageId: candidate.identity.browserPageId,
          webview: candidate.webview,
          webContentsId: candidate.webContentsId!
        })
      } catch {
        evicted = false
      } finally {
        this.evictingKeys.delete(candidate.key)
      }
      if (evicted && args.pages.get(candidate.key) === candidate) {
        args.releasePage(candidate)
      }
    }
    if (args.isDisposed()) {
      throw new Error('browser_client_page_renderer_registry_disposed')
    }
    if (state.retired) {
      throw new Error('browser_client_page_renderer_page_retired')
    }
    const existingResult = args.resolveExistingMount(args.key)
    if (existingResult) {
      return existingResult
    }
    const remainingError = args.capacityErrorFor(args.identity.partition)
    if (remainingError) {
      throw new Error(remainingError)
    }
    return args.createPageMount(args.identity, args.key)
  }
}
