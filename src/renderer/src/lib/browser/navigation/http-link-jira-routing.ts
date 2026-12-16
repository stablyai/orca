import { parseJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import type { OpenHttpLinkOptions } from './http-link-destinations'

let browserPicks = new AbortController()

/** Aborts when the person picks a browser for a Jira issue address after this call. */
export function explicitJiraBrowserOpenSignal(): AbortSignal {
  return browserPicks.signal
}

/** A browser choice for a Jira issue supersedes earlier Jira clicks in this window. */
export function cancelPendingJiraOpensForBrowserPick(url: string): void {
  if (!parseJiraIssueUrl(url)) {
    return
  }
  // No link-open request: that would also drop other pending links and editor line reveals.
  const replaced = browserPicks
  browserPicks = new AbortController()
  replaced.abort()
}

/** Tries a Jira issue address in Tasks before any browser. A held modifier or an explicit browser
 *  action picked its destination, so it is not taken, and the Jira clicks still reading their issue
 *  open nothing. When Tasks does not open the issue, `openInBrowser` opens it where the click would
 *  have gone anyway, with the reveal guard `openJiraIssueLinkInTasks` captured before its read, so a
 *  person who moved to another workspace meanwhile is not taken back. Returns whether the link was
 *  handed to Tasks, so the caller opens nothing else. A browser picked while the dynamic import of
 *  `open-jira-issue-link` is pending still replaces the click. */
export function tryOpenJiraIssueLinkInTasks(
  url: string,
  opts: OpenHttpLinkOptions,
  openInBrowser: (browserOpts: OpenHttpLinkOptions) => void
): boolean {
  if (opts.modifierHeld || opts.explicitBrowser) {
    cancelPendingJiraOpensForBrowserPick(url)
    return false
  }
  if (!parseJiraIssueUrl(url)) {
    return false
  }
  // Register before the import so a slow load cannot supersede a newer request.
  const isCurrentRequest = opts.linkContext?.isCurrentRequest ?? beginLinkOpenRequest()
  const replacedByBrowser = explicitJiraBrowserOpenSignal()
  // Keep checking the click while the browser prepares a tab or a localhost label.
  const isCurrentClick = (): boolean => !replacedByBrowser.aborted && isCurrentRequest()
  void import('@/lib/work-items/jira/open-jira-issue-link').then((m) => {
    if (!isCurrentClick()) {
      return
    }
    return m.openJiraIssueLinkInTasks(
      url,
      (canReveal) =>
        openInBrowser({
          ...opts,
          linkContext: {
            linkIntent: null,
            ...opts.linkContext,
            canReveal,
            isCurrentRequest: isCurrentClick
          }
        }),
      {
        isCurrentRequest,
        canReveal: opts.linkContext?.canReveal,
        onOpened: opts.onOpenedInTasks,
        sourceOwner: opts.jiraSourceOwner ?? opts.sourceOwner
      }
    )
  })
  return true
}
