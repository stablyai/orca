import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import { BrowserError } from '../../browser-error'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { ResolvedBrowserCommandTarget } from './agent-browser-command-target'
import type { AgentPageRouting } from './agent-page-routing'
import type { RegisteredBrowserPages } from './registered-browser-pages'

type AgentPageTargetsHost = {
  browserManager: Pick<BrowserManager, 'getWorktreeIdForTab' | 'unregisterGuest'>
  pages: Pick<
    RegisteredBrowserPages,
    | 'getRegisteredPageWebContentsId'
    | 'getRegisteredTabs'
    | 'getWebContents'
    | 'registeredTabsWithoutPopups'
  >
  routing: Pick<
    AgentPageRouting,
    'applyHeldPersonSelections' | 'effectivePage' | 'route' | 'routedPage'
  >
}

/** Picks the live page a command runs on, repairing routes that point at pages that are gone. */
export class AgentPageTargets {
  constructor(private readonly host: AgentPageTargetsHost) {}

  selectFallbackRoutedPage(worktreeId: string, excludedPageId: string): string | null {
    // A closing tab's popups close with it, so only tabs can take over.
    for (const [tabId, wcId] of this.host.pages.registeredTabsWithoutPopups(worktreeId)) {
      if (tabId !== excludedPageId && this.host.pages.getWebContents(wcId)) {
        this.host.routing.route(worktreeId, tabId)
        return tabId
      }
    }
    this.host.routing.route(worktreeId, null)
    return null
  }

  getActiveWebContentsId(): number | null {
    const routedPageId = this.host.routing.routedPage(undefined)
    return routedPageId === null
      ? null
      : (this.host.pages.getRegisteredPageWebContentsId(routedPageId) ?? null)
  }

  /** The page pageless commands target, which may be freed and need restoring before use. */
  getRoutedPageId(worktreeId?: string): string | null {
    this.host.routing.applyHeldPersonSelections(worktreeId)
    return this.host.routing.effectivePage(worktreeId)
  }

  getPageInfo(
    worktreeId?: string,
    browserPageId?: string
  ): { browserPageId: string; url: string; title: string } | null {
    try {
      const target = this.resolveCommandTarget(worktreeId, browserPageId)
      const wc = this.host.pages.getWebContents(target.webContentsId)
      if (!wc) {
        return null
      }
      return redactBrowserMetadata({
        browserPageId: target.browserPageId,
        url: wc.getURL() ?? '',
        title: wc.getTitle() ?? ''
      })
    } catch {
      return null
    }
  }

  getActivePageId(worktreeId?: string, browserPageId?: string): string | null {
    try {
      return this.resolveCommandTarget(worktreeId, browserPageId).browserPageId
    } catch {
      return null
    }
  }

  resolveCommandTarget(
    worktreeId?: string,
    browserPageId?: string,
    requireScopedTarget = false
  ): ResolvedBrowserCommandTarget {
    if (!browserPageId) {
      return requireScopedTarget
        ? this.resolveScopedActiveTab(worktreeId)
        : this.resolveActiveTab(worktreeId)
    }

    const webContentsId = this.host.pages.getRegisteredPageWebContentsId(browserPageId, worktreeId)
    if (webContentsId == null) {
      const scope = worktreeId ? ' in this worktree' : ''
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${browserPageId} was not found${scope}`
      )
    }

    if (!this.host.pages.getWebContents(webContentsId)) {
      this.host.browserManager.unregisterGuest(browserPageId)
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${browserPageId} is no longer available`
      )
    }

    return { browserPageId, webContentsId }
  }

  private resolveActiveTab(worktreeId?: string): ResolvedBrowserCommandTarget {
    const { browserManager, pages, routing } = this.host
    const preferredPageId = this.getRoutedPageId(worktreeId)
    const preferredWcId =
      preferredPageId === null
        ? undefined
        : pages.getRegisteredPageWebContentsId(preferredPageId, worktreeId)
    if (preferredPageId !== null && preferredWcId !== undefined) {
      if (pages.getWebContents(preferredWcId)) {
        return { browserPageId: preferredPageId, webContentsId: preferredWcId }
      }
      browserManager.unregisterGuest(preferredPageId)
      if (routing.routedPage(undefined) === preferredPageId) {
        routing.route(undefined, null)
      }
      if (worktreeId && routing.routedPage(worktreeId) === preferredPageId) {
        routing.route(worktreeId, null)
      }
    }
    const tabs = pages.getRegisteredTabs(worktreeId)
    if (tabs.size === 0) {
      throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
    }
    // A routed page freed while hidden stays the route; page operations restore it before running.
    const ownRoute = routing.routedPage(worktreeId || undefined)
    const keepRoute =
      ownRoute !== null &&
      ownRoute === preferredPageId &&
      pages.getRegisteredPageWebContentsId(ownRoute) === undefined

    // Persisted registrations can outlive their WebContents.
    for (const [tabId, wcId] of tabs) {
      if (pages.getWebContents(wcId)) {
        if (!keepRoute) {
          routing.route(undefined, tabId)
          if (worktreeId) {
            routing.route(worktreeId, tabId)
          }
        }
        return { browserPageId: tabId, webContentsId: wcId }
      }
      browserManager.unregisterGuest(tabId)
    }

    throw new BrowserError(
      'browser_no_tab',
      'No live browser tab available — all registered tabs have been destroyed'
    )
  }

  // Unscoped text mutations must not reach another worktree or steal focus.
  private resolveScopedActiveTab(worktreeId?: string): ResolvedBrowserCommandTarget {
    if (worktreeId) {
      return this.resolveActiveTab(worktreeId)
    }

    const worktreesWithLiveTabs = new Set<string | undefined>()
    for (const [tabId, wcId] of this.host.pages.getRegisteredTabs(undefined)) {
      if (this.host.pages.getWebContents(wcId)) {
        worktreesWithLiveTabs.add(this.host.browserManager.getWorktreeIdForTab(tabId))
      }
    }

    if (worktreesWithLiveTabs.size === 0) {
      throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
    }
    if (worktreesWithLiveTabs.size > 1) {
      throw new BrowserError(
        'browser_target_ambiguous',
        'Multiple worktrees have browser tabs open; pass --worktree to target text insertion safely'
      )
    }

    const [onlyWorktreeId] = worktreesWithLiveTabs
    return this.resolveActiveTab(onlyWorktreeId)
  }
}
