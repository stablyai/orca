import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import { resolveBrowserPageIdFromTabBar } from './browser-tab-listing'

export type BrowserPageAliasHost = Pick<
  RuntimeBrowserCommandHost,
  'getAgentBrowserBridge' | 'readBrowserTabBar'
> &
  Partial<
    Pick<RuntimeBrowserCommandHost, 'getRuntimeBrowserPageRegistry' | 'resolveWorkspaceSelector'>
  >

/** Map a copied workspace tab id (or browser workspace id) to its `browserPageId`; direct live/client page ids pass through in O(1). */
export function resolveBrowserPageAlias(
  host: BrowserPageAliasHost,
  page: string | undefined,
  worktreeId?: string
): string | undefined {
  if (!page) {
    return page
  }
  const bridge = host.getAgentBrowserBridge()
  const pages = host.getRuntimeBrowserPageRegistry?.()
  if (
    bridge?.getRegisteredPageWebContentsId(page, worktreeId) !== undefined ||
    pages?.getPage(page) !== undefined ||
    pages?.popups?.get(page) !== undefined
  ) {
    return page
  }
  const tabBar = host.readBrowserTabBar?.(worktreeId)
  return tabBar?.length ? resolveBrowserPageIdFromTabBar(tabBar, page) : page
}

export async function resolveBrowserPageReference(
  host: BrowserPageAliasHost,
  page: string | undefined,
  worktreeSelector?: string
): Promise<string | undefined> {
  if (!page) {
    return page
  }
  if (!worktreeSelector) {
    return resolveBrowserPageAlias(host, page)
  }
  const worktreeId = host.resolveWorkspaceSelector
    ? (await host.resolveWorkspaceSelector(worktreeSelector)).id
    : undefined
  return resolveBrowserPageAlias(host, page, worktreeId)
}
