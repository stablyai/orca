// Layout owner: a server writes a client-hosted page's tab before the desktop starts it; its record names that desktop.

import { randomUUID } from 'node:crypto'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  retireRuntimeBrowserClientPage,
  type BrowserClientPageCloseHost
} from './browser-client-page-close'
import type { OpenedServeBrowserPage } from '../headless/serve-browser-page-open'
import type {
  BrowserClientPageContext,
  BrowserClientPageCreateParams,
  BrowserClientPageOpeningHost
} from './browser-client-page-opening'

/** Writes the tab, then starts the page under its id; null where today's path saves it. */
export function openClientPageTabFirst(
  host: Pick<BrowserClientPageOpeningHost, 'serveBrowserTabs'> & BrowserClientPageCloseHost,
  params: BrowserClientPageCreateParams,
  context: Pick<BrowserClientPageContext, 'caller'> & { worktree: { id: string } | undefined },
  start: (pageId: string) => Promise<{ browserPageId: string }>
): Promise<{ browserPageId: string }> | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const serveTabs = host.serveBrowserTabs
  const pageId = params.page ?? randomUUID()
  const worktreeId = context.worktree?.id
    ? host.getRuntimeBrowserPageRegistry().workspaceOfPage(pageId, context.worktree.id)
    : undefined
  // A windowed server writes it too: a paired desktop draws the page from the frame that lists it.
  if (!serveTabs || !worktreeId || serveTabs.canWriteClientPageTab?.(worktreeId) === false) {
    return null
  }
  const pairedDeviceId = context.caller?.pairedDeviceId
  const page: OpenedServeBrowserPage = {
    worktreeId,
    pageId,
    url: params.url ?? 'about:blank',
    title: '',
    ...(params.targetGroupId ? { groupId: params.targetGroupId } : {}),
    ...(params.afterTabId ? { afterTabId: params.afterTabId } : {}),
    clientHost: {
      browserHostClientId: params.placement.browserHostClientId,
      ...(pairedDeviceId ? { pairedDeviceId } : {}),
      savedAt: Date.now()
    }
  }
  return serveTabs.openThenStart(
    page,
    () => start(page.pageId),
    // Published after its tab closed (or its desktop was unpaired): retire it, so no page outlives its tab.
    async (pageId) => {
      const published = host.getRuntimeBrowserPageRegistry().getPage(pageId)
      if (published?.placement.kind === 'client') {
        await retireRuntimeBrowserClientPage(host, published)
      }
    }
  )
}
