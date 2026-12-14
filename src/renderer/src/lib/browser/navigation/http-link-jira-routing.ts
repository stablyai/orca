import { parseJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'
import type { OpenHttpLinkOptions } from './http-link-destinations'

/** Tries a Jira issue address in Tasks before any browser. A held modifier or an explicit browser
 *  action picked its destination, so it is not taken. When Tasks does not open the issue, `openInBrowser`
 *  opens it with `explicitBrowser` set, where the click would have gone anyway, and the reveal guard
 *  `openJiraIssueLinkInTasks` captured before its read, so a person who moved to another workspace
 *  meanwhile is not taken back. Returns whether the link was handed to Tasks, so the caller opens
 *  nothing else. `open-jira-issue-link` loads on first use, so the link routing does not import the
 *  store and the Jira lookup up front. */
export function tryOpenJiraIssueLinkInTasks(
  url: string,
  opts: OpenHttpLinkOptions,
  openInBrowser: (browserOpts: OpenHttpLinkOptions) => void
): boolean {
  if (opts.modifierHeld || opts.explicitBrowser || !parseJiraIssueUrl(url)) {
    return false
  }
  void import('@/lib/work-items/jira/open-jira-issue-link').then((m) =>
    m.openJiraIssueLinkInTasks(
      url,
      (canReveal) =>
        openInBrowser({
          ...opts,
          explicitBrowser: true,
          linkContext: { linkIntent: null, ...opts.linkContext, canReveal }
        }),
      {
        isCurrentRequest: opts.linkContext?.isCurrentRequest,
        canReveal: opts.linkContext?.canReveal,
        onOpened: opts.onOpenedInTasks
      }
    )
  )
  return true
}
