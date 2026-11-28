// Layout owner: a windowless server writes a client-hosted page's tab before the desktop starts it; its record names that desktop.

import { randomUUID } from 'node:crypto'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { OpenedServeBrowserPage } from '../headless/serve-browser-page-open'
import type {
  BrowserClientPageContext,
  BrowserClientPageCreateParams,
  BrowserClientPageOpeningHost
} from './browser-client-page-opening'

/** Writes the tab, then starts the page under its id; null where the window or today's path saves it. */
export function openClientPageTabFirst(
  host: BrowserClientPageOpeningHost,
  params: BrowserClientPageCreateParams,
  context: BrowserClientPageContext,
  start: (pageId: string) => Promise<{ browserPageId: string }>
): Promise<{ browserPageId: string }> | null {
  const serveTabs = host.serveBrowserTabs
  const worktreeId = context.worktree?.id
  if (
    !ORCA_LAYOUT_OWNER_IS_MAIN ||
    !serveTabs ||
    !worktreeId ||
    host.getAvailableAuthoritativeWindowId?.() !== null
  ) {
    return null
  }
  const pairedDeviceId = context.caller?.pairedDeviceId
  const page: OpenedServeBrowserPage = {
    worktreeId,
    pageId: params.page ?? randomUUID(),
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
    // Its desktop owns the guest; the release that closed the tab retires it there.
    async () => {}
  )
}
