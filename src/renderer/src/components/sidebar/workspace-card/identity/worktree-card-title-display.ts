import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'

type WorktreeCardTitleDisplayInput = {
  storedDisplayName: string | null | undefined
  displayNameMode: Worktree['displayNameMode']
  branchName: string | null | undefined
  linearIssueTitle?: string | null
  jiraIssueTitle?: string | null
  issueTitle?: string | null
  reviewTitle?: string | null
}

function normalizeTitle(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

function isBranchTitle(
  normalizedDisplayName: string | null,
  normalizedBranchName: string | null
): boolean {
  return normalizedDisplayName !== null && normalizedDisplayName === normalizedBranchName
}

export function coerceWorktreeCardVisibleTitle(value: string | null | undefined): string {
  // Legacy paths can bypass title selection; normalize nullish persisted titles before trim/rename consumers.
  return typeof value === 'string' ? value : ''
}

export function getWorktreeCardTitleDisplay({
  storedDisplayName,
  displayNameMode,
  branchName,
  linearIssueTitle,
  jiraIssueTitle,
  issueTitle,
  reviewTitle
}: WorktreeCardTitleDisplayInput): string {
  const normalizedStoredDisplayName = normalizeTitle(storedDisplayName)
  const normalizedBranchName = normalizeTitle(branchName)
  const visibleStoredDisplayName = coerceWorktreeCardVisibleTitle(storedDisplayName)

  if (!normalizedBranchName) {
    return normalizedStoredDisplayName ? visibleStoredDisplayName : ''
  }

  // User-set names win even when they match the branch; mode is absent from older hosts.
  if (
    normalizedStoredDisplayName &&
    (displayNameMode === 'fixed' ||
      !isBranchTitle(normalizedStoredDisplayName, normalizedBranchName))
  ) {
    return visibleStoredDisplayName
  }

  // Prefer confirmed task/review subjects; branch identity remains available in details.
  return (
    normalizeTitle(linearIssueTitle) ??
    normalizeTitle(jiraIssueTitle) ??
    normalizeTitle(issueTitle) ??
    normalizeTitle(reviewTitle) ??
    (normalizedStoredDisplayName ? visibleStoredDisplayName : '')
  )
}

/** Under a worker line's title: its newest task, then its project and the workspace name people use elsewhere. */
export function lineIdentityNotes({
  visibleCardTitle: title,
  lineTask,
  worktree,
  repo,
  branch
}: Pick<
  WorktreeCardController,
  'visibleCardTitle' | 'lineTask' | 'worktree' | 'repo' | 'branch'
>): string[] {
  const task = lineTask?.latest ?? lineTask?.title
  const name = [title, branch].includes(worktree.displayName) ? null : worktree.displayName
  return [
    ...(task && task !== title ? [task] : []),
    [repo?.displayName, name].filter(Boolean).join(' · ')
  ].filter((note) => note !== '')
}
