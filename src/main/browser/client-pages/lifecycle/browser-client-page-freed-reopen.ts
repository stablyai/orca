import type { BrowserClientHostedPageInventory } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import type { BrowserClientPageCommandExecutorDependencies } from '../execution/browser-client-page-command-executor-dependencies'
import { BrowserClientPageCommandError } from '../execution/browser-client-page-command-failure'
import {
  requeueFreedPage,
  trackRetiringFreedPage,
  type FreedPage
} from './browser-client-page-freed-record'
import { detachPage, type BrowserClientRetainedPage } from './browser-client-page-retained-state'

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
  const { page, freed } = input
  const targetUrl = freed.restoreUrl ?? freed.inventory.currentUrl
  if (!targetUrl || targetUrl === ORCA_BROWSER_BLANK_URL || targetUrl === 'about:blank') {
    return undefined
  }
  page.pendingRestoreUrl = targetUrl
  const nav = Promise.resolve()
    .then(() => input.dependencies.routeWebContents.navigateGuest(page.lifecycleClaim, targetUrl))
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
        detachPage(input.pages, input.browserPageId, page, input.dependencies.guestBinding)
        const parked = requeueFreedPage(freed, page, input.cleanupPage(page))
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
        page.pendingRestoreUrl = undefined
        input.reopening.delete(input.browserPageId)
      }
    })
  // Prevent unhandled rejections on UI view wakes while propagating failure to command awaiters.
  nav.catch(() => {})
  input.reopening.set(input.browserPageId, nav)
  return nav
}
