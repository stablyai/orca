import type { HostedReviewProvider } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { isLinkedIssueNumber } from '../../shared/source-control/ai/recipes/source-control-ai-action-variables'
import type { WorkspaceAttachment, WorkspaceLinkedItem } from '../../shared/worktree/types'

export type PullRequestLinkedIssueMeta = {
  linkedIssue?: number | null
  linkedGitLabIssue?: number | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
}

export function inferIssueProvider(
  meta: PullRequestLinkedIssueMeta,
  provider?: HostedReviewProvider | null
): 'github' | 'gitlab' | null {
  if (provider === 'github' || provider === 'gitlab') {
    return provider
  }
  if (provider) {
    return null
  }
  const hasGitHub = isLinkedIssueNumber(meta.linkedIssue)
  const hasGitLab = isLinkedIssueNumber(meta.linkedGitLabIssue)
  if (hasGitHub !== hasGitLab) {
    return hasGitHub ? 'github' : 'gitlab'
  }
  // The creation-time item can be stale after a relink, so it only breaks a tie.
  const item = meta.linkedWorkItem
  return hasGitHub &&
    item?.type === 'issue' &&
    (item.provider === 'github' || item.provider === 'gitlab')
    ? item.provider
    : null
}

/** The forge issue number {linkedIssue} expands to; null when none is linked or both forge slots tie. */
export function linkedIssueNumberForTemplate(
  meta: PullRequestLinkedIssueMeta | null | undefined,
  provider?: HostedReviewProvider | null
): number | null {
  if (!meta) {
    return null
  }
  const resolved = inferIssueProvider(meta, provider)
  const number =
    resolved === 'github' ? meta.linkedIssue : resolved === 'gitlab' ? meta.linkedGitLabIssue : null
  return isLinkedIssueNumber(number) ? number : null
}
