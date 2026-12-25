import type { BrowserClientHostedPageInventory } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { browserClientHostJsonByteLength } from '../../../../shared/browser/client-hosting/browser-client-host-json-byte-length'
import {
  BROWSER_CLIENT_HOST_POPUP_INVENTORY_MAX_BYTES,
  BROWSER_CLIENT_HOST_POPUP_INVENTORY_MAX_POPUPS,
  BrowserClientPopupStateSnapshot,
  MAX_CLIENT_HOSTED_POPUPS_PER_OPENER,
  sanitizeBrowserClientPopupMetadata
} from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import type { BrowserRouteGuestLifecycleClaim } from '../../routing/guest-authority/browser-route-page-authority'
import type {
  BrowserClientPageLifecycleRegistry,
  BrowserClientRetainedPage
} from './browser-client-page-retained-state'
import { snapshotBrowserClientPageInventoryList } from './browser-client-page-inventory'
import { republishLiveBrowserClientPagePopups } from './browser-client-page-availability'
import { BrowserClientPageMemorySaver } from './browser-client-page-memory-saver'
import { BrowserClientPageMetadataPublisher } from './browser-client-page-metadata-publisher'
import { registerBrowserClientPageMemoryOwner } from './browser-client-page-memory-registry'
import { assertExecutionHostRouteNotSuperseded } from './browser-client-page-execution-host-supersession'
import type {
  BrowserClientPageAuthorityIdentity,
  BrowserClientPageCommandExecutorDependencies
} from '../execution/browser-client-page-command-executor-dependencies'

export function createBrowserClientExecutorSubsystems(context: {
  pages: Map<string, BrowserClientRetainedPage>
  creatingPages: ReadonlyMap<string, BrowserClientHostedPageInventory>
  deferredPages: ReadonlyMap<string, BrowserClientHostedPageInventory>
  failedPages: Map<string, BrowserClientHostedPageInventory>
  maxPages: () => number
  dependencies: BrowserClientPageCommandExecutorDependencies
  authority: () => BrowserClientPageAuthorityIdentity
  isSettled: (browserPageId: string) => boolean
  isPageMetadataPublishable: (browserPageId: string) => boolean
  isClosed: () => boolean
  assertAvailable: () => void
  cleanupPage: (page: BrowserClientRetainedPage) => Promise<void>
}) {
  const memorySaver = new BrowserClientPageMemorySaver({
    pages: context.pages,
    creatingPages: context.creatingPages,
    deferredPages: context.deferredPages,
    failedPages: context.failedPages,
    maxPages: context.maxPages,
    dependencies: context.dependencies,
    authority: context.authority,
    isSettled: context.isSettled,
    assertAvailable: context.assertAvailable,
    retireSupersededExecutionHostPages: async (route) => {
      assertExecutionHostRouteNotSuperseded(context.pages.values(), route)
    },
    cleanupPage: context.cleanupPage
  })
  const releaseMemoryOwner = registerBrowserClientPageMemoryOwner(memorySaver)
  const snapshots = createBrowserClientExecutorSnapshots({
    pages: context.pages,
    creatingPages: context.creatingPages,
    failedPages: context.failedPages,
    freedPages: memorySaver.freed,
    deferredPages: context.deferredPages,
    isClosed: context.isClosed,
    dependencies: context.dependencies
  })
  const pageMetadata = new BrowserClientPageMetadataPublisher(
    context.dependencies.pageMetadata,
    context.pages,
    context.isPageMetadataPublishable
  )
  return { memorySaver, releaseMemoryOwner, snapshots, pageMetadata }
}

export function createBrowserClientExecutorSnapshots(context: {
  pages: ReadonlyMap<string, BrowserClientRetainedPage>
  creatingPages: ReadonlyMap<string, BrowserClientHostedPageInventory>
  failedPages: ReadonlyMap<string, BrowserClientHostedPageInventory>
  freedPages: ReadonlyMap<
    string,
    { inventory: BrowserClientHostedPageInventory; metadataRevision?: number }
  >
  deferredPages: ReadonlyMap<string, BrowserClientHostedPageInventory>
  isClosed: () => boolean
  dependencies: Pick<
    BrowserClientPageCommandExecutorDependencies,
    'routeWebContents' | 'onPopupState'
  >
}) {
  return {
    snapshotPageInventory: (): readonly BrowserClientHostedPageInventory[] => {
      const freed = [...context.freedPages].map(([id, item]) => [id, item.inventory] as const)
      return snapshotBrowserClientPageInventoryList(
        new Map([...freed, ...context.deferredPages, ...context.creatingPages]),
        context.pages.values(),
        context.failedPages
      )
    },
    snapshotPopupInventory: (): readonly BrowserClientPopupStateSnapshot[] =>
      context.isClosed()
        ? []
        : snapshotBrowserClientPopupInventory(
            context.pages.values(),
            context.dependencies.routeWebContents
          ),
    republishPagePopups: (browserPageId: string, pageHostGeneration: number): void => {
      const page = context.isClosed() ? undefined : context.pages.get(browserPageId)
      if (page && page.generation === pageHostGeneration) {
        republishLiveBrowserClientPagePopups(context.dependencies, page)
      }
    }
  }
}

export function snapshotBrowserClientPopupInventory(
  pages: Iterable<{
    generation: number
    inventory: BrowserClientHostedPageInventory
    lifecycleClaim: BrowserRouteGuestLifecycleClaim
    retiring: Promise<void> | null
    reconciling: boolean
  }>,
  routeWebContents: Pick<BrowserClientPageLifecycleRegistry, 'listPopups'>
): readonly BrowserClientPopupStateSnapshot[] {
  const snapshots: BrowserClientPopupStateSnapshot[] = []
  for (const page of pages) {
    if (page.retiring || page.reconciling || page.inventory.state !== 'active') {
      continue
    }
    for (const popup of routeWebContents.listPopups?.(page.lifecycleClaim) ?? []) {
      const sanitized = sanitizeBrowserClientPopupMetadata({ url: popup.url, title: popup.title })
      snapshots.push(
        Object.freeze({
          browserPageId: popup.browserPageId,
          openerBrowserPageId: page.inventory.browserPageId,
          openerPageHostGeneration: page.generation,
          revision: popup.revision,
          url: sanitized.url,
          title: sanitized.title,
          loading: popup.loading
        })
      )
    }
  }
  return Object.freeze(snapshots)
}

/** Redact, clamp, deduplicate, and byte-budget each popup individually so one bad entry cannot wipe attach inventory. */
export function prepareBrowserClientPopupInventoryForAttach(
  rawPopups: readonly BrowserClientPopupStateSnapshot[]
): BrowserClientPopupStateSnapshot[] | undefined {
  if (rawPopups.length === 0) {
    return undefined
  }
  const accepted: BrowserClientPopupStateSnapshot[] = []
  const seenIds = new Set<string>()
  const countByOpener = new Map<string, number>()
  for (const raw of rawPopups) {
    if (accepted.length >= BROWSER_CLIENT_HOST_POPUP_INVENTORY_MAX_POPUPS) {
      break
    }
    const sanitized = sanitizeBrowserClientPopupMetadata({ url: raw.url, title: raw.title })
    const parsed = BrowserClientPopupStateSnapshot.safeParse({
      ...raw,
      url: sanitized.url,
      title: sanitized.title
    })
    if (!parsed.success || seenIds.has(parsed.data.browserPageId)) {
      continue
    }
    const openerCount = countByOpener.get(parsed.data.openerBrowserPageId) ?? 0
    if (openerCount >= MAX_CLIENT_HOSTED_POPUPS_PER_OPENER) {
      continue
    }
    const next = [...accepted, parsed.data]
    if (browserClientHostJsonByteLength(next) > BROWSER_CLIENT_HOST_POPUP_INVENTORY_MAX_BYTES) {
      continue
    }
    seenIds.add(parsed.data.browserPageId)
    countByOpener.set(parsed.data.openerBrowserPageId, openerCount + 1)
    accepted.push(parsed.data)
  }
  return accepted.length > 0 ? accepted : undefined
}
