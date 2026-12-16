import { parseJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import type { OpenHttpLinkOptions } from './http-link-destinations'

let browserPicks = new AbortController()

/** Aborts when the person picks a browser for a Jira issue address after this call. */
export function explicitJiraBrowserOpenSignal(): AbortSignal {
  return browserPicks.signal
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
  if (!parseJiraIssueUrl(url)) {
    return false
  }
  if (opts.modifierHeld || opts.explicitBrowser) {
    // No link-open request: that would also drop other pending links and editor line reveals.
    const replaced = browserPicks
    browserPicks = new AbortController()
    replaced.abort()
    return false
  }
  // Register before the import so a slow load cannot supersede a newer request.
  const isCurrentRequest = opts.linkContext?.isCurrentRequest ?? beginLinkOpenRequest()
  const replacedByBrowser = explicitJiraBrowserOpenSignal()
  void import('@/lib/work-items/jira/open-jira-issue-link').then((m) => {
    if (replacedByBrowser.aborted || !isCurrentRequest()) {
      return
    }
    return m.openJiraIssueLinkInTasks(
      url,
      (canReveal) =>
        openInBrowser({
          ...opts,
          linkContext: { linkIntent: null, ...opts.linkContext, canReveal }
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
