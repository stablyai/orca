import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import { BrowserError } from '../../../browser/browser-error'
import {
  sameRuntimeBrowserPlacement,
  type RuntimeBrowserPlacement
} from '#shared/browser/client-hosting/runtime-browser-placement'
import { closeRuntimeBrowserClientPage } from './runtime-browser-client-page-creation'
import type { RuntimeBrowserClientPage } from './runtime-browser-page-registry'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import { resolveBrowserPageReference } from '../tabs/browser-page-alias'

// Engine-free Node hosts also close client-hosted pages.
export type BrowserClientPageCloseHost = Pick<
  RuntimeBrowserCommandHost,
  | 'getRuntimeBrowserPageRegistry'
  | 'getBrowserHostLeaseRegistry'
  | 'retireRuntimeOwnedBrowserSessionTab'
  | 'notifyHeadlessBrowserSessionTabsChanged'
  | 'notifyBrowserPageList'
  | 'resolveBrowserWorkspace'
  | 'readBrowserTabBar'
> &
  Partial<
    Pick<
      RuntimeBrowserCommandHost,
      'getAgentBrowserBridge' | 'resolveWorkspaceSelector' | 'serveBrowserTabs'
    >
  >

type PageCloseParams = { page?: string; worktree?: string }

export async function retireFailedBrowserClientPagePublication(
  host: BrowserClientPageCloseHost,
  browserPageId: string,
  placement: RuntimeBrowserPlacement
): Promise<void> {
  const page = host.getRuntimeBrowserPageRegistry().getPage(browserPageId)
  if (page && sameRuntimeBrowserPlacement(page.placement, placement)) {
    await retireRuntimeBrowserClientPage(host, page)
  }
}

export async function retireRuntimeBrowserClientPage(
  host: BrowserClientPageCloseHost,
  clientPage: RuntimeBrowserClientPage
): Promise<{ closed: true }> {
  const authority = host.getBrowserHostLeaseRegistry()
  const initializing = authority.cancelClientPageInitialization(
    clientPage.browserPageId,
    clientPage.placement
  )
  // Retained tabs outlive placements; requiring an absent host would make them impossible to dismiss.
  const hadPlacement = Boolean(!initializing && authority.getPlacement(clientPage.browserPageId))
  if (
    hadPlacement &&
    !authority.queueAwayPageClose(clientPage.browserPageId, clientPage.placement)
  ) {
    await closeRuntimeBrowserClientPage(authority, {
      browserPageId: clientPage.browserPageId,
      placement: clientPage.placement
    })
  }
  const pages = host.getRuntimeBrowserPageRegistry()
  if (!pages.retirePage(clientPage.browserPageId, clientPage.placement)) {
    if (!hadPlacement || pages.getPage(clientPage.browserPageId)) {
      throw new Error('browser_page_placement_stale')
    }
    return { closed: true }
  }
  if (host.retireRuntimeOwnedBrowserSessionTab) {
    host.retireRuntimeOwnedBrowserSessionTab(clientPage.workspaceId, clientPage.browserPageId)
  } else {
    host.notifyBrowserPageList(clientPage)
  }
  return { closed: true }
}

type LogicalTabQueries = {
  browserTabList(params: { worktree?: string }): Promise<{ tabs: { browserPageId: string }[] }>
  browserTabCurrent(params: { worktree?: string }): Promise<{ tab: { browserPageId: string } }>
}

/** Resolve index/current against the complete logical list so client pages cannot be mistaken for engine tabs. */
export async function resolveClientPageToClose(
  host: Pick<
    BrowserClientPageCloseHost,
    | 'getRuntimeBrowserPageRegistry'
    | 'resolveBrowserWorkspace'
    | 'readBrowserTabBar'
    | 'getAgentBrowserBridge'
    | 'resolveWorkspaceSelector'
  >,
  queries: LogicalTabQueries,
  params: PageCloseParams & { index?: number }
): Promise<RuntimeBrowserClientPage | undefined> {
  const pages = host.getRuntimeBrowserPageRegistry()
  if (params.page) {
    const resolvedPage =
      (await resolveBrowserPageReference(
        {
          getAgentBrowserBridge: () => host.getAgentBrowserBridge?.() ?? null,
          getRuntimeBrowserPageRegistry: () => pages,
          readBrowserTabBar: host.readBrowserTabBar,
          resolveWorkspaceSelector: host.resolveWorkspaceSelector ?? host.resolveBrowserWorkspace
        },
        params.page,
        params.worktree
      )) ?? params.page
    const page = pages.getPage(resolvedPage)
    if (
      page &&
      params.worktree &&
      (await host.resolveBrowserWorkspace(params.worktree)).id !==
        toWireWorkspaceId(page.workspaceId)
    ) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${page.browserPageId} was not found in this worktree`
      )
    }
    return page
  }
  const workspaceId = params.worktree
    ? (await host.resolveBrowserWorkspace(params.worktree)).id
    : undefined
  if (pages.pagesOf(workspaceId).length === 0) {
    return undefined
  }
  const tab =
    params.index !== undefined
      ? (await queries.browserTabList({ worktree: params.worktree })).tabs[params.index]
      : (await queries.browserTabCurrent({ worktree: params.worktree })).tab
  return tab ? pages.getPage(tab.browserPageId) : undefined
}

async function closeRegisteredBrowserClientPage(
  host: BrowserClientPageCloseHost,
  params: PageCloseParams
): Promise<{ closed: true } | null> {
  const resolvedPage = params.page
    ? ((await resolveBrowserPageReference(
        {
          getAgentBrowserBridge: () => host.getAgentBrowserBridge?.() ?? null,
          getRuntimeBrowserPageRegistry: () => host.getRuntimeBrowserPageRegistry(),
          readBrowserTabBar: host.readBrowserTabBar,
          resolveWorkspaceSelector: host.resolveWorkspaceSelector ?? host.resolveBrowserWorkspace
        },
        params.page,
        params.worktree
      )) ?? params.page)
    : undefined
  const clientPage = resolvedPage
    ? host.getRuntimeBrowserPageRegistry().getPage(resolvedPage)
    : undefined
  if (!clientPage) {
    return null
  }
  if (
    params.worktree &&
    (await host.resolveBrowserWorkspace(params.worktree)).id !==
      toWireWorkspaceId(clientPage.workspaceId)
  ) {
    throw new BrowserError(
      'browser_tab_not_found',
      `Browser page ${clientPage.browserPageId} was not found in this worktree`
    )
  }
  return retireRuntimeBrowserClientPage(host, clientPage)
}

/** Runtime records can retire without an engine; refuse targets outside those records. */
export async function closeBrowserPageWithoutEngine(
  host: BrowserClientPageCloseHost,
  params: PageCloseParams,
  unavailable: () => BrowserError
): Promise<{ closed: true }> {
  const closed = await closeRegisteredBrowserClientPage(host, params)
  if (closed) {
    return closed
  }
  if (params.page) {
    const worktreeId = params.worktree
      ? (await host.resolveBrowserWorkspace(params.worktree)).id
      : host.serveBrowserTabs?.savedWorktreeOf(params.page)
    if (
      worktreeId &&
      host.retireRuntimeOwnedBrowserSessionTab?.(worktreeId, params.page) === true
    ) {
      return { closed: true }
    }
  }
  throw unavailable()
}
