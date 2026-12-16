import { closeBrowserMemoryPage } from '../../../browser/guest-lifecycle/browser-page-memory'
import type { RuntimeBrowserTabQueries } from './browser-tab-queries'
import {
  resolveClientPageToClose,
  retireRuntimeBrowserClientPage
} from '../client-pages/browser-client-page-close'
import { BrowserError } from '../../../browser/browser-error'
import { browserManager } from '../../../browser/guest-lifecycle/manager/browser-manager'
import { closeBrowserTabInRenderer } from './browser-tab-renderer-close'
import { resolveReadyBrowserTargetWindowId } from './browser-target-window'
import { resolveBrowserPageReference } from './browser-page-alias'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from '../commands/browser-command-targets'

export class RuntimeBrowserTabClose {
  constructor(
    private readonly queries: Pick<
      RuntimeBrowserTabQueries,
      'browserTabList' | 'browserTabCurrent'
    >,
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      | 'getRuntimeBrowserPageRegistry'
      | 'resolveBrowserWorkspace'
      | 'getBrowserHostLeaseRegistry'
      | 'retireRuntimeOwnedBrowserSessionTab'
      | 'notifyHeadlessBrowserSessionTabsChanged'
      | 'notifyBrowserPageList'
      | 'getAgentBrowserBridge'
      | 'resolveWorkspaceSelector'
      | 'getAvailableAuthoritativeWindowId'
      | 'getOffscreenBrowserBackend'
      | 'getAuthoritativeWindowId'
      | 'ownerWindowKeyForBrowserTarget'
    > &
      Partial<Pick<RuntimeBrowserCommandHost, 'readBrowserTabBar'>>,
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'resolveBrowserWorktreeId' | 'retireGhostBrowserSessionRow'
    > &
      Partial<Pick<RuntimeBrowserCommandTargets, 'resolveBrowserCommandTarget'>>
  ) {}

  async browserTabClose(params: {
    index?: number
    page?: string
    worktree?: string
  }): Promise<{ closed: boolean }> {
    const resolvedPage = params.page
      ? ((await resolveBrowserPageReference(this.host, params.page, params.worktree)) ??
        params.page)
      : params.page
    const targetParams = resolvedPage !== params.page ? { ...params, page: resolvedPage } : params
    const clientPage = await resolveClientPageToClose(this.host, this.queries, targetParams)
    if (clientPage) {
      return retireRuntimeBrowserClientPage(this.host, clientPage)
    }
    const pageParam =
      typeof targetParams.page === 'string' && targetParams.page.length > 0
        ? targetParams.page
        : null
    const bridge = this.host.getAgentBrowserBridge()
    if (!bridge) {
      // Even without a live browser session, a retained row may still need retirement.
      if (
        pageParam &&
        params.worktree &&
        this.targets.retireGhostBrowserSessionRow(
          (await this.host.resolveWorkspaceSelector(params.worktree)).id,
          pageParam
        )
      ) {
        return { closed: true }
      }
      throw new BrowserError('browser_no_tab', 'No browser session is active')
    }
    // An index names a listed row, which then closes exactly like `--page`.
    const indexed =
      pageParam === null && params.index !== undefined
        ? await this.listedTabAt(params.index, params.worktree)
        : null
    const current =
      pageParam === null && params.index === undefined
        ? await this.queries.browserTabCurrent({ worktree: params.worktree }).catch((error) => {
            if (error instanceof BrowserError && error.code === 'browser_no_tab') {
              return null
            }
            throw error
          })
        : null
    const selected = indexed ?? current?.tab
    const namedPageId = pageParam ?? selected?.browserPageId ?? null
    const explicitPage = namedPageId !== null
    const explicitWs =
      !selected && explicitPage && params.worktree
        ? await this.host.resolveWorkspaceSelector(params.worktree)
        : undefined
    const fallbackTarget =
      !selected && !explicitPage
        ? await (this.targets.resolveBrowserCommandTarget?.({ worktree: params.worktree }) ??
            this.targets
              .resolveBrowserWorktreeId(params.worktree)
              .then((id) => ({ worktreeId: id, hostId: undefined })))
        : undefined
    const worktreeId = selected?.worktreeId ?? explicitWs?.id ?? fallbackTarget?.worktreeId
    const ownerHostId =
      explicitWs?.hostId ??
      fallbackTarget?.hostId ??
      (selected && params.worktree
        ? (await this.host.resolveWorkspaceSelector(params.worktree).catch(() => undefined))?.hostId
        : undefined)

    let tabId: string | null = null
    if (namedPageId !== null) {
      tabId = namedPageId
    } else {
      // Unmounted tabs need renderer fallback when the bridge has not registered them.
      const tabs = bridge.getRegisteredTabs(worktreeId)
      const entries = [...tabs.entries()]
      const activeEntry = entries.find(([, wcId]) => wcId === bridge.getActiveWebContentsId())
      if (activeEntry) {
        tabId = activeEntry[0]
      }
    }

    // Popups are windows, not renderer tabs; close them as the page's own window.close() would.
    const popupPageId = tabId ?? bridge.getActivePageId(worktreeId)
    if (
      popupPageId &&
      bridge.getRegisteredTabs(worktreeId).has(popupPageId) &&
      (await browserManager.closePopupPage(popupPageId))
    ) {
      return { closed: true }
    }

    const authoritativeWindowId = this.host.getAvailableAuthoritativeWindowId()
    const offscreen = authoritativeWindowId !== null ? null : this.host.getOffscreenBrowserBackend()
    if (offscreen) {
      // An implicit close needs a real active page or would falsely report success.
      const resolvedTabId = tabId ?? bridge.getActivePageId(worktreeId)
      if (!resolvedTabId) {
        return { closed: false }
      }
      if (explicitPage && !bridge.getRegisteredTabs(worktreeId).has(resolvedTabId)) {
        if (this.targets.retireGhostBrowserSessionRow(worktreeId, resolvedTabId)) {
          // A freed page keeps its history and downloads in the backend until closed there too.
          await offscreen.closeTab(resolvedTabId)
          return { closed: true }
        }
        const scope = worktreeId ? ' in this worktree' : ''
        throw new BrowserError(
          'browser_tab_not_found',
          `Browser page ${resolvedTabId} was not found${scope}`
        )
      }
      await offscreen.closeTab(resolvedTabId)
      // Destroying the guest alone leaves paired clients' session rows stale.
      if (worktreeId) {
        if (this.host.retireRuntimeOwnedBrowserSessionTab) {
          this.host.retireRuntimeOwnedBrowserSessionTab(worktreeId, resolvedTabId)
        } else {
          this.host.notifyHeadlessBrowserSessionTabsChanged?.(worktreeId)
        }
      }
      return { closed: true }
    }

    if (
      authoritativeWindowId === null &&
      tabId &&
      !bridge.getRegisteredTabs(worktreeId).has(tabId)
    ) {
      if (this.targets.retireGhostBrowserSessionRow(worktreeId, tabId)) {
        return { closed: true }
      }
      const scope = worktreeId ? ' in this worktree' : ''
      throw new BrowserError('browser_tab_not_found', `Browser page ${tabId} was not found${scope}`)
    }

    const ownerWorktreeId =
      worktreeId ?? (tabId ? browserManager.getWorktreeIdForTab(tabId) : undefined) ?? undefined
    const windowId = await resolveReadyBrowserTargetWindowId(
      {
        getAuthoritativeWindowId: () =>
          authoritativeWindowId ?? this.host.getAuthoritativeWindowId(),
        ownerWindowKeyForBrowserTarget: (target) =>
          this.host.ownerWindowKeyForBrowserTarget?.(target) ?? null
      },
      {
        worktreeId: ownerWorktreeId,
        hostId: ownerHostId,
        browserPageId: tabId ?? undefined
      },
      10_000
    )
    await closeBrowserTabInRenderer(windowId, tabId, worktreeId, { skipReadinessWait: true })
    if (tabId) {
      closeBrowserMemoryPage(tabId)
    }

    return { closed: true }
  }

  // Why the listing: indexes must match `tab list`, which includes restored tabs not yet loaded.
  private async listedTabAt(index: number, worktree: string | undefined) {
    const tabs = (await this.queries.browserTabList({ worktree })).tabs
    if (!Number.isInteger(index) || index < 0 || index >= tabs.length) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Tab index ${index} out of range (0-${tabs.length - 1})`
      )
    }
    return tabs[index]
  }
}
