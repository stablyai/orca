import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import { BrowserError } from '../../../browser/browser-error'
import {
  sameRuntimeBrowserPlacement,
  type RuntimeBrowserPlacement
} from '../../../../shared/browser/client-hosting/runtime-browser-placement'
import { closeRuntimeBrowserClientPage } from './runtime-browser-client-page-creation'
import type {
  RuntimeBrowserClientPage,
  RuntimeBrowserClientPopup
} from './runtime-browser-page-registry'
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
  if (!initializing && authority.getPlacement(clientPage.browserPageId)) {
    await closeRuntimeBrowserClientPage(authority, {
      browserPageId: clientPage.browserPageId,
      placement: clientPage.placement
    })
  }
  if (
    !host.getRuntimeBrowserPageRegistry().retirePage(clientPage.browserPageId, clientPage.placement)
  ) {
    throw new Error('browser_page_placement_stale')
  }
  if (host.retireRuntimeOwnedBrowserSessionTab) {
    host.retireRuntimeOwnedBrowserSessionTab(clientPage.workspaceId, clientPage.browserPageId)
  } else {
    host.notifyBrowserPageList(clientPage)
  }
  return { closed: true }
}

export function clientHostedPopupSwitchError(browserPageId: string): BrowserError {
  return new BrowserError(
    'browser_error',
    `Client-hosted popup ${browserPageId} cannot be selected as the active tab; pass --page ${browserPageId} instead.`
  )
}

export async function closeRuntimeBrowserClientPopup(
  host: Pick<
    BrowserClientPageCloseHost,
    'getRuntimeBrowserPageRegistry' | 'getBrowserHostLeaseRegistry'
  >,
  popup: RuntimeBrowserClientPopup
): Promise<{ closed: true }> {
  const pages = host.getRuntimeBrowserPageRegistry()
  const authority = host.getBrowserHostLeaseRegistry()
  const currentPlacement = authority.getPlacement(popup.openerBrowserPageId)
  const removeLocalPopup = (): void => {
    if (pages.getPage(popup.openerBrowserPageId)) {
      try {
        pages.popups?.close(popup.remotePopupPageId, popup.openerBrowserPageId, popup.placement)
      } catch {
        // Opener placement may already have changed.
      }
    }
  }
  if (!currentPlacement || !sameRuntimeBrowserPlacement(currentPlacement, popup.placement)) {
    throw new BrowserError(
      'browser_error',
      `Popup ${popup.browserPageId} cannot be closed because its host placement is unavailable.`
    )
  }
  const issued = authority.issueClientPageCommand(
    {
      authorityRuntimeId: authority.authorityRuntimeId,
      authorityEpoch: authority.authorityEpoch,
      browserPageId: popup.openerBrowserPageId,
      browserHostClientId: popup.placement.browserHostClientId,
      browserHostGeneration: popup.placement.browserHostGeneration,
      pageHostGeneration: popup.placement.pageHostGeneration
    },
    {
      type: 'closePopup',
      popupPageId: popup.remotePopupPageId
    }
  )
  const result = await issued.result
  if (result.status === 'failed') {
    if (result.errorCode === 'browser_tab_not_found') {
      removeLocalPopup()
    }
    throw new BrowserError(
      result.errorCode === 'browser_tab_not_found' ? 'browser_tab_not_found' : 'browser_error',
      result.errorMessage ?? `Failed to close popup ${popup.browserPageId}`
    )
  }
  if (
    result.value &&
    typeof result.value === 'object' &&
    'closed' in result.value &&
    result.value.closed === false
  ) {
    throw new BrowserError('browser_error', `Failed to close popup ${popup.browserPageId}`)
  }
  removeLocalPopup()
  return { closed: true }
}

type LogicalTabQueries = {
  browserTabList(params: { worktree?: string }): Promise<{ tabs: { browserPageId: string }[] }>
  browserTabCurrent(params: { worktree?: string }): Promise<{ tab: { browserPageId: string } }>
}

export type ClientTargetToClose =
  | { kind: 'page'; page: RuntimeBrowserClientPage }
  | { kind: 'popup'; popup: RuntimeBrowserClientPopup }

/** Resolve index/current against the complete logical list so client pages and popups cannot be mistaken for engine tabs. */
export async function resolveClientTargetToClose(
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
): Promise<ClientTargetToClose | undefined> {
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
    const popup = page ? undefined : pages.popups?.get(resolvedPage)
    const target = page ?? popup
    if (
      target &&
      params.worktree &&
      (await host.resolveBrowserWorkspace(params.worktree)).id !==
        toWireWorkspaceId(target.workspaceId)
    ) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${target.browserPageId} was not found in this worktree`
      )
    }
    if (page) {
      return { kind: 'page', page }
    }
    return popup ? { kind: 'popup', popup } : undefined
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
  if (!tab) {
    return undefined
  }
  const page = pages.getPage(tab.browserPageId)
  if (page) {
    return { kind: 'page', page }
  }
  const popup = pages.popups?.get(tab.browserPageId)
  return popup ? { kind: 'popup', popup } : undefined
}

export async function closeRegisteredBrowserClientPage(
  host: BrowserClientPageCloseHost,
  params: PageCloseParams
): Promise<{ closed: true } | null> {
  const pages = host.getRuntimeBrowserPageRegistry()
  const resolvedPage = params.page
    ? ((await resolveBrowserPageReference(
        {
          getAgentBrowserBridge: () => host.getAgentBrowserBridge?.() ?? null,
          getRuntimeBrowserPageRegistry: () => pages,
          readBrowserTabBar: host.readBrowserTabBar,
          resolveWorkspaceSelector: host.resolveWorkspaceSelector ?? host.resolveBrowserWorkspace
        },
        params.page,
        params.worktree
      )) ?? params.page)
    : undefined
  const clientPage = resolvedPage ? pages.getPage(resolvedPage) : undefined
  const clientPopup = !clientPage && resolvedPage ? pages.popups?.get(resolvedPage) : undefined
  const target = clientPage ?? clientPopup
  if (!target) {
    return null
  }
  if (
    params.worktree &&
    (await host.resolveBrowserWorkspace(params.worktree)).id !==
      toWireWorkspaceId(target.workspaceId)
  ) {
    throw new BrowserError(
      'browser_tab_not_found',
      `Browser page ${target.browserPageId} was not found in this worktree`
    )
  }
  return clientPopup
    ? closeRuntimeBrowserClientPopup(host, clientPopup)
    : retireRuntimeBrowserClientPage(host, clientPage!)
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
