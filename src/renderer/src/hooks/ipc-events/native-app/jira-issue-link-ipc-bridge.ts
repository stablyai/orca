import { openWindowJiraIssueLink } from '@/lib/browser/navigation/app-http-link-open'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'

/** Main hands over a Jira issue address clicked in this window; Tasks opens it, otherwise the system browser does, as before. */
export function registerJiraIssueLinkIpcBridge(unsubs: (() => void)[]): void {
  const onJiraIssueLink = window.api.shell.onJiraIssueLink
  if (!onJiraIssueLink) {
    return
  }
  unsubs.push(
    onJiraIssueLink((url) => {
      if (!openWindowJiraIssueLink(url, false)) {
        void openSystemHttpLink(url)
      }
    })
  )
}
