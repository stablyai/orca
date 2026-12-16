import { openJiraIssueLink } from '@/lib/browser/navigation/http-link-jira-routing'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'

/** Main hands over a Jira issue address clicked in this window; Tasks opens it, otherwise the system browser does, as before. */
export function registerJiraIssueLinkIpcBridge(unsubs: (() => void)[]): void {
  const onJiraIssueLink = window.api.shell.onJiraIssueLink
  if (!onJiraIssueLink) {
    return
  }
  unsubs.push(
    onJiraIssueLink((url) => {
      const openInSystemBrowser = (): 'system-browser' => {
        void openSystemHttpLink(url)
        return 'system-browser'
      }
      if (openJiraIssueLink(url, {}, openInSystemBrowser) === null) {
        openInSystemBrowser()
      }
    })
  )
}
