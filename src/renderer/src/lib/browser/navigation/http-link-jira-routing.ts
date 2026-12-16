import { parseJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'
import type { ParsedJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'
import { beginJiraLinkOpenRequest, isCurrentJiraLinkOpen } from '@/lib/links/link-open-request'
import type { OpenHttpLinkOptions } from './http-link-destinations'
import type { HttpLinkDestination } from './http-link-routing'

/** A Jira issue address the person chose to open, with the request it started in this window. */
export type JiraIssueLinkOpen = { issue: ParsedJiraIssueUrl; requestId: number }

/** Starts this window's latest Jira request when `url` is a Jira issue address, before anything the
 *  click waits for. Returns null, starting nothing, for any other address. */
export function beginJiraIssueLinkOpen(url: string, linkOpen: boolean): JiraIssueLinkOpen | null {
  const issue = parseJiraIssueUrl(url)
  return issue ? { issue, requestId: beginJiraLinkOpenRequest(linkOpen) } : null
}

/** A browser the person picked for a Jira issue address supersedes the earlier Jira clicks in this
 *  window and leaves other pending links and line reveals alone. Returns the open's guard, or
 *  undefined for any other address. */
export function beginPickedBrowserOpen(url: string): (() => boolean) | undefined {
  const open = beginJiraIssueLinkOpen(url, false)
  return open ? () => isCurrentJiraLinkOpen(open.requestId, false) : undefined
}

/** Opens a Jira issue address the person clicked, and returns null for any other address so the
 *  caller opens it. The click is this window's latest Jira request, started by the caller as
 *  `jiraIssueOpen` or here, so an earlier Jira click still reading its issue or getting a browser
 *  ready opens nothing. A held modifier or an explicit browser action picked a browser, so the issue
 *  opens there at once. Otherwise Tasks tries the issue first. When Tasks does not open it,
 *  `openInBrowser` opens it where the click would have gone anyway, with the reveal guard
 *  `openJiraIssueLinkInTasks` captured before its read, so a person who moved to another workspace
 *  meanwhile is not taken back. */
export function openJiraIssueLink(
  url: string,
  opts: OpenHttpLinkOptions,
  openInBrowser: (browserOpts: OpenHttpLinkOptions) => HttpLinkDestination
): HttpLinkDestination | null {
  const pickedBrowser = opts.modifierHeld || opts.explicitBrowser
  const linkRequest = opts.linkContext?.isCurrentRequest
  // A picked browser or the caller's own link-open guard leaves other pending links alone.
  const linkOpen = !pickedBrowser && !linkRequest
  const open = opts.jiraIssueOpen ?? beginJiraIssueLinkOpen(url, linkOpen)
  if (!open) {
    return null
  }
  const isCurrentRequest = (): boolean =>
    isCurrentJiraLinkOpen(open.requestId, linkOpen) && linkRequest?.() !== false
  // A request the caller started can be replaced while it waited for this call.
  if (!isCurrentRequest()) {
    return 'none'
  }
  // The browser checks it again while it prepares a tab or a localhost label.
  const linkContext = { linkIntent: null, ...opts.linkContext, isCurrentRequest }
  if (pickedBrowser) {
    return openInBrowser({ ...opts, linkContext })
  }
  void import('@/lib/work-items/jira/open-jira-issue-link').then((m) => {
    if (!isCurrentRequest()) {
      return
    }
    return m.openJiraIssueLinkInTasks(
      open.issue,
      (canReveal) => openInBrowser({ ...opts, linkContext: { ...linkContext, canReveal } }),
      {
        isCurrentRequest,
        canReveal: opts.linkContext?.canReveal,
        onOpened: opts.onOpenedInTasks,
        sourceOwner: opts.jiraSourceOwner ?? opts.sourceOwner
      }
    )
  })
  return 'none'
}
