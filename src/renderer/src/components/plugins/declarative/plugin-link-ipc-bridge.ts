import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { parseJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'

/** A consented web link clicked in a plugin's Link or Markdown link follows the link setting. */
export function registerPluginLinkIpcBridge(unsubs: (() => void)[]): void {
  const onOpenHttpLink = window.api?.plugins?.onOpenHttpLink
  if (!onOpenHttpLink) {
    return
  }
  unsubs.push(
    onOpenHttpLink(({ url, click }) => {
      const { jiraRequestId } = click
      const issue = jiraRequestId ? parseJiraIssueUrl(url) : null
      openAppHttpLink(url, {
        localSource: true,
        event: click,
        // The request the click started before main's consent, so a newer Jira open replaces it.
        jiraIssueOpen: issue && jiraRequestId ? { issue, requestId: jiraRequestId } : undefined
      })
    })
  )
}
