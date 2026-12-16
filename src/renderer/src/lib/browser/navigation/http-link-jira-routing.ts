import { parseJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'
import type { ParsedJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'
import {
  beginJiraLinkOpenRequest,
  claimLinkOpenRequest,
  isCurrentJiraLinkOpen
} from '@/lib/links/link-open-request'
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

/** A browser choice for a Jira issue address replaces the pending Jira opens and leaves other links
 *  and line reveals alone. Returns its guard, or undefined for any other address. */
export function beginPickedBrowserOpen(url: string): (() => boolean) | undefined {
  const open = beginJiraIssueLinkOpen(url, false)
  return open ? () => isCurrentJiraLinkOpen(open.requestId, false) : undefined
}

/** Opens a clicked Jira issue address; returns null for any other address so the caller opens it.
 *  Tasks and the browser share one request, so a newer Jira open stops both. A browser choice opens
 *  there at once; otherwise Tasks tries first and `openInBrowser` takes what it cannot show. */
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
  // A request reserved before a wait (a plugin's consent) takes the link-open place only now.
  if (opts.jiraIssueOpen && linkOpen) {
    claimLinkOpenRequest(open.requestId)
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
