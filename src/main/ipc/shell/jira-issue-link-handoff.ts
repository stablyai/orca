import { shell, type WebContents } from 'electron'
import { parseJiraIssueUrl } from '../../../shared/jira/jira-issue-url'
import { getTrustedUIRendererWebContents } from '../ui'

export const OPEN_JIRA_ISSUE_LINK_CHANNEL = 'shell:openJiraIssueLink'

/** Opens a link clicked in a window. A Jira issue address from Orca's UI window goes to its renderer,
 *  which opens the issue in Tasks or returns the address through `shell:openUrl`; anything else opens in the system browser. */
export function openExternalUrlFromWindow(source: WebContents, url: string): Promise<void> {
  const renderer = getTrustedUIRendererWebContents()
  if (renderer && renderer.id === source.id && parseJiraIssueUrl(url)) {
    renderer.send(OPEN_JIRA_ISSUE_LINK_CHANNEL, url)
    return Promise.resolve()
  }
  return shell.openExternal(url)
}
