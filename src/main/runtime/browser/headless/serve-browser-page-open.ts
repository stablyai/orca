// Main writes a served page's tab before the page starts; these build that write and its refusal.

import { BrowserError } from '../../../browser/browser-error'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { ServeBrowserPageState } from './serve-browser-tab-layout'

export type OpenedServeBrowserPage = ServeBrowserPageState & {
  profileId?: string
  groupId?: string
  /** The server tab id the new tab follows in its group. */
  afterTabId?: string
  /** An existing tab the page joins; a new tab, named by the page, otherwise. */
  browserTabId?: string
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
        ...(page.afterTabId ? { afterTabId: page.afterTabId } : {})
      }
}

/** A refused open started nothing; its code goes back to the caller. */
export function serveBrowserOpenRefusal(code: string, joining: boolean): BrowserError {
  return new BrowserError(
    code === 'tab_not_found' ? 'browser_tab_not_found' : 'invalid_argument',
    `The browser ${joining ? 'page' : 'tab'} could not be opened: ${code}`
  )
}
