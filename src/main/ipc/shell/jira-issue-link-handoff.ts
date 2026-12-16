import { shell, type WebContents } from 'electron'
import { parseJiraIssueUrl } from '../../../shared/jira/jira-issue-url'
import { senderIs } from '../../window/app-window-registry'
import { sendToSenderWindow } from '../../window/app-window-routing'

export const OPEN_JIRA_ISSUE_LINK_CHANNEL = 'shell:openJiraIssueLink'

/** Opens a link clicked in a window. A Jira issue address clicked in the main window goes back to that
 *  window's renderer, which opens the issue in Tasks or returns the address through `shell:openUrl`.
 *  Every other address, and every address clicked in another window, opens in the system browser: the
 *  other windows' `openTaskPage` only sends the main window to its Tasks list and does not carry the
 *  issue. An address the main window cannot receive any more opens in the system browser too. */
export function openExternalUrlFromWindow(source: WebContents, url: string): Promise<void> {
  if (
    senderIs(source, 'main') &&
    parseJiraIssueUrl(url) &&
    sendToSenderWindow(source, OPEN_JIRA_ISSUE_LINK_CHANNEL, url)
  ) {
    return Promise.resolve()
  }
  return shell.openExternal(url)
}
