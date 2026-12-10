import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { openJiraIssueLinkInTasks } from '@/lib/work-items/jira/open-jira-issue-link'

/** Main hands over a Jira issue address clicked in this window; Tasks opens it, otherwise the system browser does, as before. */
export function registerJiraIssueLinkIpcBridge(unsubs: (() => void)[]): void {
  const onJiraIssueLink = window.api.shell.onJiraIssueLink
  if (!onJiraIssueLink) {
    return
  }
  unsubs.push(
    onJiraIssueLink((url) => {
      void openJiraIssueLinkInTasks(url, () => void openSystemHttpLink(url))
    })
  )
}
