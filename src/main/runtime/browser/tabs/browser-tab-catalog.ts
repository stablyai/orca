import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import type {
  RuntimeBrowserClientPage,
  RuntimeBrowserClientPopup
} from '../client-pages/runtime-browser-page-registry'
import type { BrowserTabListResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'
import { mergeBrowserTabListing } from './browser-tab-listing'
import { BrowserError } from '../../../browser/browser-error'
import { browserManager } from '../../../browser/guest-lifecycle/manager/browser-manager'
import type {
  BrowserCommandTargetParams,
  RuntimeBrowserCommandHost
} from '../commands/browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from '../commands/browser-command-targets'

/** A client page's row in a tab list (index 0 until the list numbers it). */
export function clientPageTab(
  page: RuntimeBrowserClientPage
): BrowserTabListResult['tabs'][number] {
  const profile =
    browserSessionRegistry.getProfile(page.browserProfileId) ??
    browserSessionRegistry.getDefaultProfile()
  return {
    browserPageId: page.browserPageId,
    index: 0,
    url: page.url,
    title: page.title,
    active: page.active,
    loadError: null,
    certificateFailure: null,
    // A teammate's page is in their own workspace, which callers know as the Home.
    worktreeId: toWireWorkspaceId(page.workspaceId),
    profileId: profile.id,
    profileLabel: profile.label
  }
}

/** A client popup's row in a tab list (index 0 until the list numbers it). */
export function clientPopupTab(
  popup: RuntimeBrowserClientPopup
): BrowserTabListResult['tabs'][number] {
  const profile =
    browserSessionRegistry.getProfile(popup.browserProfileId) ??
    browserSessionRegistry.getDefaultProfile()
  return {
    browserPageId: popup.browserPageId,
    index: 0,
    url: popup.url,
    title: popup.title,
    active: false,
    loadError: null,
    certificateFailure: null,
    worktreeId: toWireWorkspaceId(popup.workspaceId),
    profileId: profile.id,
    profileLabel: profile.label,
    openerBrowserPageId: popup.openerBrowserPageId
  }
}

export class RuntimeBrowserTabCatalog {
  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      | 'getAgentBrowserBridge'
      | 'resolveBrowserWorkspace'
      | 'getRuntimeBrowserPageRegistry'
      | 'readBrowserTabBar'
    >,
    private readonly targets: Pick<RuntimeBrowserCommandTargets, 'requireAgentBrowserBridge'>
  ) {}

  listLogicalBrowserTabs(
    worktreeId: string | undefined,
    clientPages: readonly RuntimeBrowserClientPage[]
  ): BrowserTabListResult['tabs'] {
    const clientPageActive = clientPages.some((page) => page.active)
    const bridge = this.host.getAgentBrowserBridge()
    const liveTabs =
      bridge && typeof bridge.tabList === 'function'
        ? bridge.tabList(worktreeId).tabs.map((tab) => ({
            ...this.enrichBrowserTabInfo(tab),
            active: clientPageActive ? false : tab.active
          }))
        : []
    const clientPopups =
      this.host.getRuntimeBrowserPageRegistry().popups?.forPages(clientPages) ?? []
    const clientTabs = [...clientPages.map(clientPageTab), ...clientPopups.map(clientPopupTab)]
    // Why no window check: headless snapshots list saved pages not yet started, which load on switch too.
    const rawTabBar = this.host.readBrowserTabBar?.(worktreeId) ?? []
    const tabBar = bridge
      ? rawTabBar.map((entry) => ({
          ...entry,
          profileLabel: entry.profileId
            ? (browserSessionRegistry.getProfile(entry.profileId)?.label ?? null)
            : null
        }))
      : rawTabBar.filter((entry) => entry.clientHosted)
    const routedPageId =
      !clientPageActive && bridge && typeof bridge.getRoutedPageId === 'function'
        ? bridge.getRoutedPageId(worktreeId)
        : null
    return mergeBrowserTabListing({ tabBar, liveTabs, clientTabs, routedPageId })
  }

  async assertClientPageWorkspace(
    page: Pick<RuntimeBrowserClientPage, 'browserPageId' | 'workspaceId'>,
    selector: string | undefined
  ): Promise<void> {
    if (!selector) {
      return
    }
    const workspace = await this.host.resolveBrowserWorkspace(selector)
    if (workspace.id !== toWireWorkspaceId(page.workspaceId)) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${page.browserPageId} was not found in this worktree`
      )
    }
  }

  async resolveClientHostedBrowserPage(
    params: BrowserCommandTargetParams
  ): Promise<RuntimeBrowserClientPage | undefined> {
    const pages = this.host.getRuntimeBrowserPageRegistry()
    if (params.page) {
      const page = pages.getPage(params.page)
      if (page) {
        await this.assertClientPageWorkspace(page, params.worktree)
      }
      return page
    }
    // Unscoped commands never route to client pages, as in client automation.
    if (!params.worktree) {
      return undefined
    }
    const workspaceId = (await this.host.resolveBrowserWorkspace(params.worktree)).id
    return pages.pagesOf(workspaceId).find((page) => page.active)
  }

  describeClientHostedBrowserTab(
    page: Pick<RuntimeBrowserClientPage, 'browserPageId' | 'workspaceId'>,
    explicitWorktreeId?: string
  ): BrowserTabListResult['tabs'][number] {
    const registry = this.host.getRuntimeBrowserPageRegistry()
    const opener =
      registry.getPage(page.browserPageId) ?? registry.popups?.getOpener(page.browserPageId)
    // Preserve the caller's scope so the returned index matches `tab list`, `switch`, and `close`.
    const tab = this.listLogicalBrowserTabs(
      explicitWorktreeId,
      registry.pagesNamed(opener, explicitWorktreeId)
    ).find((candidate) => candidate.browserPageId === page.browserPageId)
    if (!tab) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${page.browserPageId} was not found`
      )
    }
    return tab
  }

  describeBrowserTab(
    browserPageId: string,
    explicitWorktreeId?: string
  ): BrowserTabListResult['tabs'][number] {
    const worktreeId = explicitWorktreeId ?? browserManager.getWorktreeIdForTab(browserPageId)
    const tab = this.targets
      .requireAgentBrowserBridge()
      .tabList(worktreeId)
      .tabs.find((entry) => entry.browserPageId === browserPageId)
    if (!tab) {
      const scope = worktreeId ? ' in this worktree' : ''
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${browserPageId} was not found${scope}`
      )
    }
    // Why the caller's scope: the index must be the one `tab list`, `switch` and `close` use there.
    const listed = this.listLogicalBrowserTabs(
      explicitWorktreeId,
      this.host.getRuntimeBrowserPageRegistry().pagesOf(explicitWorktreeId)
    ).find((entry) => entry.browserPageId === browserPageId)
    return listed ?? this.enrichBrowserTabInfo(tab)
  }

  private enrichBrowserTabInfo(
    tab: BrowserTabListResult['tabs'][number]
  ): BrowserTabListResult['tabs'][number] {
    const rawProfileId = browserManager.getSessionProfileIdForTab(tab.browserPageId)
    const profile =
      browserSessionRegistry.getProfile(rawProfileId ?? 'default') ??
      browserSessionRegistry.getDefaultProfile()
    return {
      ...tab,
      worktreeId: browserManager.getWorktreeIdForTab(tab.browserPageId) ?? null,
      profileId: profile.id,
      profileLabel: profile.label
    }
  }
}
