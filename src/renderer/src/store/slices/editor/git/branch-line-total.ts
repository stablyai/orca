import type { GitBranchLineTotal, GitStatusResult } from '#shared/git/status/git-status-types'

/** The branch's line total after a status read; the previous object when nothing in it changed. */
export function branchLineTotalAfterStatus(
  previous: GitBranchLineTotal | null,
  status: Pick<GitStatusResult, 'branchLineTotal' | 'branchLineTotalUnavailable' | 'didHitLimit'>
): GitBranchLineTotal | null {
  // Omission preserves deferred totals; explicit unavailability clears only its own fork point.
  const unavailable =
    status.branchLineTotalUnavailable !== undefined &&
    status.branchLineTotalUnavailable === previous?.mergeBase
  if (status.didHitLimit || unavailable) {
    return null
  }
  const next = status.branchLineTotal ?? previous
  return previous && next && sameBranchLineTotal(previous, next) ? previous : next
}

function sameBranchLineTotal(a: GitBranchLineTotal, b: GitBranchLineTotal): boolean {
  return (
    a.mergeBase === b.mergeBase &&
    sameLineCount(a, b) &&
    sameLineCount(a.test, b.test) &&
    sameLineCount(a.generated, b.generated)
  )
}

type LineCount = { added: number; removed: number }

function sameLineCount(a: LineCount | undefined, b: LineCount | undefined): boolean {
  return a?.added === b?.added && a?.removed === b?.removed
}
