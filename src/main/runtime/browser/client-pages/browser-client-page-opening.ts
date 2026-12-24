import { randomUUID } from 'node:crypto'
import { openClientPageTabFirst } from './browser-client-page-tab-record'
import { BrowserError } from '../../../browser/browser-error'
import { activeRpcBrowserPagePicker } from '../../../browser/agent-browser/session-routing/person-pick-hold'
import { retireFailedBrowserClientPagePublication } from './browser-client-page-close'
import '../../../browser/network/execution-routes/browser-network-execution-route'
import { browserNetworkExecutionHostKey } from '../../../../shared/browser/client-hosting/browser-network-execution-host'
import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { BrowserHostLease } from '../../browser-host/leases/browser-host-lease-records'
import {
  publishCreatedBrowserSessionTab,
  resolveBrowserTabCreateFocus
} from '../tabs/browser-tab-create-publication'
import {
  createRuntimeBrowserClientPage,
  navigateRuntimeBrowserClientPage
} from './runtime-browser-client-page-creation'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import {
  acquirePairedPageHost,
  BROWSER_HOST_UNAVAILABLE_MESSAGE,
  canPlacePairedPage,
  hasPairedPageHost
} from './paired-page-host-selection'

export { BROWSER_HOST_UNAVAILABLE_MESSAGE, canPlacePairedPage, hasPairedPageHost }

// Engine-free Node hosts also place pages on paired desktops.
export type BrowserClientPageOpeningHost = Pick<
  RuntimeBrowserCommandHost,
  | 'getAgentBrowserBridge'
  | 'resolveBrowserWorkspace'
  | 'resolveBrowserNetworkExecutionHost'
  | 'getBrowserHostLeaseRegistry'
  | 'getBrowserHostRequestRegistry'
  | 'getPairedDeviceName'
  | 'getRuntimeBrowserPageRegistry'
  | 'markHeadlessBrowserSessionTabActive'
  | 'notifyHeadlessBrowserSessionTabsChanged'
  | 'notifyBrowserPageList'
  | 'retireRuntimeOwnedBrowserSessionTab'
> &
  Partial<Pick<RuntimeBrowserCommandHost, 'serveBrowserTabs' | 'getAvailableAuthoritativeWindowId'>>

type ResolvedWorkspace = Awaited<ReturnType<RuntimeBrowserCommandHost['resolveBrowserWorkspace']>>

export type BrowserClientPageCreateParams = {
  url?: string
  page?: string
  activate?: boolean
  navigation?: RuntimeNavigationTarget
  targetGroupId?: string
  /** Layout owner: the server tab the new tab follows in its group. */
  afterTabId?: string
  placement: { kind: 'client'; browserHostClientId: string }
}

export type BrowserClientPageCaller = {
  pairedDeviceId?: string
  clientKind?: 'mobile' | 'runtime'
  selectsHostList?: boolean
  signal?: AbortSignal
}

export const DEFAULT_BROWSER_PROFILE_ID = 'default'

export type BrowserClientPageContext = {
  worktree: ResolvedWorkspace | undefined
  browserProfileId: string
  caller: BrowserClientPageCaller | undefined
}

export async function createBrowserClientPage(
  host: BrowserClientPageOpeningHost,
  params: BrowserClientPageCreateParams,
  context: BrowserClientPageContext
): Promise<{ browserPageId: string }> {
  if (params.page) {
    const pages = host.getRuntimeBrowserPageRegistry()
    if (
      pages.getPage(params.page) ||
      pages.popups.get(params.page) ||
      pages.hasLocalPopupId(params.page)
    ) {
      throw new Error('browser_page_replacement_requires_retirement')
    }
  }
  const start = (page = params.page) => startBrowserClientPage(host, { ...params, page }, context)
  return openClientPageTabFirst(host, params, context, start) ?? start()
}

async function startBrowserClientPage(
  host: BrowserClientPageOpeningHost,
  params: BrowserClientPageCreateParams,
  context: BrowserClientPageContext
): Promise<{ browserPageId: string }> {
  const { worktree, browserProfileId, caller } = context
  if (!caller?.pairedDeviceId) {
    throw new BrowserError(
      'forbidden',
      'Client-hosted browser pages require an authenticated paired runtime.'
    )
  }
  if (!worktree) {
    throw new BrowserError(
      'invalid_argument',
      'Client-hosted browser pages require an explicit workspace.'
    )
  }
  const url = params.url ?? 'about:blank'
  // Read now: the commit runs when the desktop answers, outside this call.
  const picker = activeRpcBrowserPagePicker()
  const focus = resolveBrowserTabCreateFocus({
    activate: params.activate,
    navigation: params.navigation,
    clientKind: caller.clientKind,
    selectsHostList: caller.selectsHostList
  })
  const browserPageId = params.page ?? randomUUID()
  const executionHost = await host.resolveBrowserNetworkExecutionHost(worktree)
  const authority = host.getBrowserHostLeaseRegistry()
  const pages = host.getRuntimeBrowserPageRegistry()
  if (
    pages.getPage(browserPageId) ||
    pages.popups.get(browserPageId) ||
    pages.hasLocalPopupId(browserPageId)
  ) {
    throw new Error('browser_page_replacement_requires_retirement')
  }
  let publication: Promise<void> | undefined
  const created = await createRuntimeBrowserClientPage(authority, {
    browserPageId,
    browserHostClientId: params.placement.browserHostClientId,
    pairedDeviceId: caller.pairedDeviceId,
    browserProfileId,
    executionHost,
    workspaceId: worktree.id,
    signal: caller.signal,
    committed: (placement) => {
      let filedUnder = worktree.id
      try {
        filedUnder = pages.publishClientPage(
          {
            browserPageId,
            workspaceId: worktree.id,
            browserProfileId,
            executionHostKey: browserNetworkExecutionHostKey(executionHost),
            placement: placement,
            pairedDeviceId: caller.pairedDeviceId,
            url: 'about:blank',
            loading: url !== 'about:blank',
            active: focus.startsActive
          },
          picker
        ).workspaceId
        publication = publishCreatedBrowserSessionTab(host, {
          placementKind: 'client',
          browserPageId,
          worktreeId: worktree.id,
          focus,
          clientNavigationId: caller.pairedDeviceId,
          targetGroupId: params.targetGroupId
        })
      } catch (error) {
        if (pages.retirePage(browserPageId, placement)) {
          host.retireRuntimeOwnedBrowserSessionTab?.(filedUnder, browserPageId)
        }
        throw error
      }
    }
  })
  try {
    await publication
  } catch (error) {
    await retireFailedBrowserClientPagePublication(host, browserPageId, created.placement)
    throw error
  }
  if (url !== 'about:blank') {
    // A failed navigation leaves the page where it was.
    const loaded = await navigateRuntimeBrowserClientPage(authority, {
      browserPageId,
      placement: created.placement,
      url
    })
      .then(() => ({ url }))
      .catch(() => ({}))
    host.notifyBrowserPageList(
      pages.updatePage(browserPageId, created.placement, { ...loaded, loading: false })
    )
  }
  return { browserPageId }
}

export function assertClientOpenableUrl(url: string): void {
  const protocol = new URL(url).protocol
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new BrowserError('invalid_argument', 'Only http(s) URLs can be opened on the client.')
  }
}

export async function createBrowserPageOnPairedHost(
  host: BrowserClientPageOpeningHost,
  params: Omit<BrowserClientPageCreateParams, 'placement'> & { worktree?: string },
  browserProfileId: string,
  /** The server's own browser, used when no paired desktop takes the page. */
  fallback?: () => Promise<{ browserPageId: string }>,
  signal?: AbortSignal,
  /** The caller's own resolve of `params.worktree`, reused instead of resolving again. */
  resolvedWorktree?: Promise<ResolvedWorkspace>
): Promise<{ browserPageId: string }> {
  signal?.throwIfAborted()
  const { worktree: selector, ...rest } = params
  const worktree = selector
    ? await (resolvedWorktree ?? host.resolveBrowserWorkspace(selector))
    : undefined
  signal?.throwIfAborted()
  let lease: BrowserHostLease
  try {
    // With a fallback, ask a desktop even while it hosts: its own setting decides, and a sleeping one times out.
    // An older desktop can't be asked, so one already hosting keeps the page.
    const askDesktop = fallback !== undefined && host.getBrowserHostRequestRegistry().hasVolunteer()
    lease = await acquirePairedPageHost(host, worktree?.id, askDesktop, signal)
  } catch (error) {
    if (fallback && error instanceof BrowserError && error.code === 'browser_host_unavailable') {
      // A caller gone while the desktop was asked must not open, or move every screen to, a page.
      signal?.throwIfAborted()
      return fallback()
    }
    throw error
  }
  signal?.throwIfAborted()
  return createBrowserClientPage(
    host,
    { ...rest, placement: { kind: 'client', browserHostClientId: lease.browserHostClientId } },
    {
      worktree,
      browserProfileId,
      caller: { pairedDeviceId: lease.pairedDeviceId, clientKind: 'runtime', signal }
    }
  )
}
