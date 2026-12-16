// Main writes a served page's tab before the page starts; these build that write and its refusal.

import { randomUUID } from 'node:crypto'
import { BrowserError } from '../../../browser/browser-error'
import { NewGroupSplit } from '../../../../shared/rpc-contract/workspace-layout/workspace-layout-terminal-tab-params'
import type {
  LayoutCommand,
  NewGroupSplit as NewGroupSplitSpec
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { BrowserTabClientHost } from '../../../../shared/browser/client-hosting/browser-tab-client-host'
import type { ServeBrowserPageState } from './serve-browser-tab-layout'
import type { ServeBrowserTabs } from './serve-browser-tabs'

export type OpenedServeBrowserPage = ServeBrowserPageState & {
  profileId?: string
  groupId?: string
  split?: NewGroupSplitSpec
  /** The server tab id the new tab follows in its group. */
  afterTabId?: string
  /** An existing tab the page joins; a new tab, named by the page, otherwise. */
  browserTabId?: string
  /** The paired desktop that runs the page, for a client-hosted one. */
  clientHost?: BrowserTabClientHost
}

/** Main's command for a page about to start: its own tab, named by the page, or a page of the tab it joins. */
export function serveBrowserOpenCommand(page: OpenedServeBrowserPage): LayoutCommand {
  const { worktreeId: workspace, pageId, browserTabId } = page
  return browserTabId
    ? { type: 'openBrowserPage', workspace, browserTabId, pageId }
    : {
        type: 'openBrowserTab',
        workspace,
        pageId,
        ...(page.profileId ? { profileId: page.profileId } : {}),
        ...(page.groupId ? { groupId: page.groupId } : {}),
        ...(page.split ? { split: page.split } : {}),
        ...(page.afterTabId ? { afterTabId: page.afterTabId } : {}),
        ...(page.clientHost ? { clientHost: page.clientHost } : {})
      }
}

/** A refused open started nothing; its code goes back to the caller. */
export function serveBrowserOpenRefusal(code: string, joining: boolean): BrowserError {
  return new BrowserError(
    code === 'tab_not_found' ? 'browser_tab_not_found' : 'invalid_argument',
    `The browser ${joining ? 'page' : 'tab'} could not be opened: ${code}`
  )
}

/** Opens an out-of-process engine page through ServeBrowserTabs when groupSplit is set; starts directly otherwise. */
export function openEngineTabWithGroupSplit(input: {
  host: { serveBrowserTabs?: Pick<ServeBrowserTabs, 'openThenStart'> }
  worktreeId: string | undefined
  requestedPageId: string | undefined
  url?: string
  rawParams: Record<string, unknown>
  start: (adoptedPageId: string | undefined) => Promise<{ browserPageId: string }>
  stop: (pageId: string) => Promise<void>
}): Promise<{ browserPageId: string }> {
  const { host, worktreeId, requestedPageId, rawParams, start, stop } = input
  const parsed =
    rawParams.groupSplit !== undefined ? NewGroupSplit.safeParse(rawParams.groupSplit) : null
  const split = parsed?.success ? parsed.data : undefined
  if (!split || !worktreeId || !host.serveBrowserTabs) {
    return start(requestedPageId)
  }
  const pageId = requestedPageId ?? randomUUID()
  const url = input.url ?? (typeof rawParams.url === 'string' ? rawParams.url : 'about:blank')
  return host.serveBrowserTabs.openThenStart(
    {
      worktreeId,
      pageId,
      url,
      title: '',
      ...(typeof rawParams.profileId === 'string' ? { profileId: rawParams.profileId } : {}),
      ...(typeof rawParams.targetGroupId === 'string' ? { groupId: rawParams.targetGroupId } : {}),
      split,
      ...(typeof rawParams.afterTabId === 'string' ? { afterTabId: rawParams.afterTabId } : {}),
      ...(typeof rawParams.browserTabId === 'string'
        ? { browserTabId: rawParams.browserTabId }
        : {})
    },
    () => start(pageId),
    stop
  )
}
