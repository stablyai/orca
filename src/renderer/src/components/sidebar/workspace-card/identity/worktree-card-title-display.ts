import type { Worktree } from '../../../../../../shared/worktree/types'

type WorktreeCardTitleDisplayInput = {
  storedDisplayName: string | null | undefined
  displayNameMode: Worktree['displayNameMode']
  branchName: string | null | undefined
  linearIssueTitle?: string | null
  jiraIssueTitle?: string | null
  issueTitle?: string | null
  reviewTitle?: string | null
  /** Replaces a bare-branch title where nothing else names the project, e.g. its name. */
  branchTitleFallback?: string | null
}

function normalizeComparableTitle(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

function normalizeTitle(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) {
    return null
  }
  if (/^(Loading .+|.+ details unavailable)$/i.test(trimmed)) {
    return null
  }
  return trimmed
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
  reviewTitle,
  branchTitleFallback
}: WorktreeCardTitleDisplayInput): string {
  const normalizedStoredDisplayName = normalizeComparableTitle(storedDisplayName)
  const normalizedBranchName = normalizeComparableTitle(branchName)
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
    normalizeComparableTitle(branchTitleFallback) ??
    (normalizedStoredDisplayName ? visibleStoredDisplayName : '')
  )
}

/** Classic cards keep the stored name unless a project fallback applies; linked titles still outrank that fallback. */
export function getWorktreeCardVisibleTitle({
  newCardStyle,
  ...input
}: WorktreeCardTitleDisplayInput & { newCardStyle: boolean }): string {
  return newCardStyle || normalizeComparableTitle(input.branchTitleFallback)
    ? getWorktreeCardTitleDisplay(input)
    : coerceWorktreeCardVisibleTitle(input.storedDisplayName)
}
