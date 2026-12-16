import {
  BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH,
  type BrowserClientHostedPageInventory,
  type BrowserClientHostCommandEvent
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
import { getBrowserPageIdleDiscard } from '../../guest-lifecycle/browser-page-idle-discard'
import { browserGuestShowsFormPost } from '../../guest-lifecycle/browser-guest-freeing'
import type { BrowserClientPageNetworkRoute } from '../../network/client-routes/browser-client-page-network-route'
import type {
  BrowserClientPageAuthorityIdentity,
  BrowserClientPageCommandExecutorDependencies
} from '../execution/browser-client-page-command-executor-dependencies'
import {
  BrowserClientPageCommandError,
  isBrowserClientPageCleanupFailure
} from '../execution/browser-client-page-command-failure'
import { publishBrowserClientRetainedPage } from './browser-client-page-availability'
import { createReservedBrowserClientPage } from './browser-client-page-creation'
import { selectPreferredBrowserClientPageRenderer as pickRenderer } from '../renderer/browser-client-page-renderer-contract'
import {
  applyFreedProfileSwitch,
  applyFreedReclaim,
  assertFreedCloseAuthority,
  assertFreedCommandAuthority,
  awaitWithSignal,
  canSkipFreedReopen,
  trackRetiringFreedPage,
  validateFreedNavigationUrl,
  validateFreedProfileSwitch,
  validateFreedReclaim,
  type FreedPage
} from './browser-client-page-freed-record'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'

export type BrowserClientPageMemorySaverHost = {
  pages: Map<string, BrowserClientRetainedPage>
  creatingPages: ReadonlyMap<string, BrowserClientHostedPageInventory>
  deferredPages: ReadonlyMap<string, BrowserClientHostedPageInventory>
  failedPages: Map<string, BrowserClientHostedPageInventory>
  maxPages: () => number
  dependencies: BrowserClientPageCommandExecutorDependencies
  authority(): BrowserClientPageAuthorityIdentity
  isSettled(browserPageId: string): boolean
  assertAvailable(): void
  retireSupersededExecutionHostPages(route: BrowserClientPageNetworkRoute): Promise<void>
  cleanupPage(page: BrowserClientRetainedPage): Promise<void>
}

export async function recreateFreedBrowserClientPage(input: {
  browserPageId: string
  freed: FreedPage
  freedPages: Map<string, FreedPage>
  pages: Map<string, BrowserClientRetainedPage>
  failedPages: Map<string, BrowserClientHostedPageInventory>
  dependencies: BrowserClientPageCommandExecutorDependencies
  authority: BrowserClientPageAuthorityIdentity
  signal: AbortSignal
  targetRendererWebContentsId?: number
  assertAvailable(): void
  retireSupersededExecutionHostPages(route: BrowserClientPageNetworkRoute): Promise<void>
}): Promise<BrowserClientRetainedPage> {
  const { browserPageId, freed, dependencies, targetRendererWebContentsId: targetId } = input
  await awaitWithSignal(freed.retiring, input.signal)
  const { inventory } = freed
  const event: BrowserClientHostCommandEvent = {
    ...freed.createEvent,
    authorityRuntimeId: inventory.authorityRuntimeId,
    authorityEpoch: inventory.authorityEpoch,
    browserHostClientId: inventory.browserHostClientId,
    browserHostGeneration: inventory.browserHostGeneration,
    pageHostGeneration: inventory.pageHostGeneration
  }
  try {
    return await createReservedBrowserClientPage(
      {
        ...dependencies,
        ...input.authority,
        selectRenderer: () =>
          pickRenderer(dependencies.selectRenderer, freed.rendererWebContentsId, targetId),
        initialMetadataRevision: freed.metadataRevision,
        retireSupersededExecutionHostPages: input.retireSupersededExecutionHostPages
      },
      event,
      input.signal,
      input.assertAvailable,
      (created) => {
        if (input.freedPages.get(browserPageId) !== freed) {
          throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
        }
        input.freedPages.delete(browserPageId)
        created.inventory = freed.inventory
        publishBrowserClientRetainedPage(input.dependencies, input.pages, created)
      }
    )
  } catch (error) {
    if (isBrowserClientPageCleanupFailure(error) && input.freedPages.get(browserPageId) === freed) {
      input.freedPages.delete(browserPageId)
      input.failedPages.set(
        browserPageId,
        Object.freeze({ ...freed.inventory, state: 'outcomeUnknown' })
      )
    }
    throw error
  }
}

export function commitFreedLivePage(input: {
  browserPageId: string
  page: BrowserClientRetainedPage
  guest: Electron.WebContents
  currentUrl?: string
  pages: Map<string, BrowserClientRetainedPage>
  freedPages: Map<string, FreedPage>
  failedPages: Map<string, BrowserClientHostedPageInventory>
  dependencies: BrowserClientPageCommandExecutorDependencies
  cleanupPage(page: BrowserClientRetainedPage): Promise<void>
}): boolean {
  const { browserPageId, page, guest } = input
  const currentUrl = input.currentUrl ?? guest.getURL()
  const normalizedUrl = currentUrl ? normalizeBrowserNavigationUrl(currentUrl) : null
  if (
    (!input.currentUrl && browserGuestShowsFormPost(guest)) ||
    !normalizedUrl ||
    normalizedUrl.startsWith('file:') ||
    currentUrl.length > BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH
  ) {
    return false
  }
  page.releaseAvailabilityWatch?.()
  page.releaseAvailabilityWatch = undefined
  input.pages.delete(browserPageId)
  input.dependencies.guestBinding.release(page.registration, 'guest-destroyed')
  const scheduler = getBrowserPageIdleDiscard()
  scheduler.retired(browserPageId, guest.id)
  if (guest.isDestroyed()) {
    scheduler.destroyed(browserPageId, guest.id)
  } else {
    guest.once('destroyed', () => scheduler.destroyed(browserPageId, guest.id))
  }
  const freed: FreedPage = {
    inventory: Object.freeze({ ...page.inventory, currentUrl }),
    createEvent: page.createEvent,
    ...(page.metadataRevision ? { metadataRevision: page.metadataRevision } : {}),
    rendererWebContentsId: page.renderer.rendererWebContentsId,
    retiring: input.cleanupPage(page)
  }
  trackRetiringFreedPage(browserPageId, freed, input.freedPages, input.failedPages)
  return true
}

export type FreedCommandSettlement =
  | { kind: 'handled' }
  | { kind: 'continue'; fallbackReopen?: () => void }

export async function settleFreedPageCommand(input: {
  event: BrowserClientHostCommandEvent
  signal: AbortSignal
  freed: FreedPage
  freedPages: Map<string, FreedPage>
  hasBindReplacement: boolean
  assertAvailable(): void
  isWaking(browserPageId: string): boolean
  waitWaking(browserPageId: string, signal: AbortSignal): Promise<void>
  drop(browserPageId: string): Promise<void>
  remakeForCommand(
    browserPageId: string,
    signal: AbortSignal,
    skipReopen: boolean
  ): Promise<(() => void) | undefined>
}): Promise<FreedCommandSettlement> {
  const { event, signal, freed } = input
  switch (event.command.type) {
    case 'closePage':
      assertFreedCloseAuthority(freed, event)
      await input.drop(event.browserPageId)
      return { kind: 'handled' }
    case 'reclaimPage':
      input.assertAvailable()
      validateFreedReclaim(freed, event)
      await awaitWithSignal(freed.retiring, signal)
      if (input.isWaking(event.browserPageId)) {
        await input.waitWaking(event.browserPageId, signal)
        if (!input.freedPages.has(event.browserPageId)) {
          return { kind: 'continue' }
        }
      }
      input.assertAvailable()
      if (input.freedPages.get(event.browserPageId) !== freed) {
        throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
      }
      input.freedPages.set(event.browserPageId, applyFreedReclaim(freed, event))
      return { kind: 'handled' }
    case 'switchProfile': {
      input.assertAvailable()
      const profile = validateFreedProfileSwitch(freed, event, input.hasBindReplacement)
      await awaitWithSignal(freed.retiring, signal)
      if (input.isWaking(event.browserPageId)) {
        await input.waitWaking(event.browserPageId, signal)
        if (!input.freedPages.has(event.browserPageId)) {
          return { kind: 'continue' }
        }
      }
      input.assertAvailable()
      if (input.freedPages.get(event.browserPageId) !== freed) {
        throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
      }
      input.freedPages.set(event.browserPageId, applyFreedProfileSwitch(freed, event, profile))
      return { kind: 'handled' }
    }
    case 'createPage':
    case 'restorePage':
      return { kind: 'continue' }
    case 'navigate': {
      assertFreedCommandAuthority(freed, event)
      validateFreedNavigationUrl(event.command.url)
      const fallbackReopen = await input.remakeForCommand(event.browserPageId, signal, true)
      return { kind: 'continue', fallbackReopen }
    }
    case 'automation': {
      assertFreedCommandAuthority(freed, event)
      const isGoto = event.command.method === 'browser.goto'
      const skipReopen = canSkipFreedReopen(event)
      if (isGoto && typeof event.command.params.url === 'string') {
        validateFreedNavigationUrl(event.command.params.url)
      }
      const fallbackReopen = await input.remakeForCommand(event.browserPageId, signal, skipReopen)
      return { kind: 'continue', fallbackReopen }
    }
  }
}

export type WakeEntry = {
  promise: Promise<void>
  needsReopen: boolean
  reopened: boolean
  targetRendererWebContentsId?: number
  reopen?: Promise<void>
  published?: { page: BrowserClientRetainedPage; freed: FreedPage }
}

export function createFallbackReopen(
  browserPageId: string,
  entry: WakeEntry,
  pages: ReadonlyMap<string, BrowserClientRetainedPage>,
  reopen: (page: BrowserClientRetainedPage, freed: FreedPage) => Promise<void> | undefined
): () => void {
  return () => {
    entry.needsReopen = true
    const pub = entry.published
    if (!entry.reopened && pub && pages.get(browserPageId) === pub.page) {
      entry.reopened = true
      entry.reopen = reopen(pub.page, pub.freed)
    }
  }
}

export function startFreedPageReopen(input: {
  browserPageId: string
  page: BrowserClientRetainedPage
  freed: FreedPage
  pages: Map<string, BrowserClientRetainedPage>
  freedPages: Map<string, FreedPage>
  failedPages: Map<string, BrowserClientHostedPageInventory>
  reopening: Map<string, Promise<void>>
  dependencies: BrowserClientPageCommandExecutorDependencies
  cleanupPage(page: BrowserClientRetainedPage): Promise<void>
}): Promise<void> | undefined {
  const targetUrl = input.freed.restoreUrl ?? input.freed.inventory.currentUrl
  if (!targetUrl || targetUrl === ORCA_BROWSER_BLANK_URL || targetUrl === 'about:blank') {
    return undefined
  }
  const nav = Promise.resolve()
    .then(() =>
      input.dependencies.routeWebContents.navigateGuest(input.page.lifecycleClaim, targetUrl)
    )
    .then((navigated) => {
      if (!navigated) {
        throw new BrowserClientPageCommandError('browser_client_page_navigation_failed')
      }
    })
    .catch((error) => {
      if (
        input.reopening.get(input.browserPageId) === nav &&
        input.pages.get(input.browserPageId) === input.page &&
        input.page.generation === input.freed.inventory.pageHostGeneration
      ) {
        input.pages.delete(input.browserPageId)
        input.dependencies.guestBinding.release(input.page.registration, 'guest-destroyed')
        const parked: FreedPage = { ...input.freed, retiring: input.cleanupPage(input.page) }
        trackRetiringFreedPage(input.browserPageId, parked, input.freedPages, input.failedPages)
      }
      throw error instanceof BrowserClientPageCommandError
        ? error
        : new BrowserClientPageCommandError('browser_client_page_navigation_failed', {
            cause: error
          })
    })
    .finally(() => {
      if (input.reopening.get(input.browserPageId) === nav) {
        input.reopening.delete(input.browserPageId)
      }
    })
  // Prevent unhandled rejections on UI view wakes while propagating failure to command awaiters.
  nav.catch(() => {})
  input.reopening.set(input.browserPageId, nav)
  return nav
}
