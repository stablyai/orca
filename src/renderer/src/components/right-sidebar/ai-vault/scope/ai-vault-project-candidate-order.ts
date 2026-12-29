/** Where a session's project candidate came from; `prior` is a path a moved workspace left behind. */
export type AiVaultProjectCandidateSource = 'worktree' | 'setup' | 'prior'

type OrderedCandidate = { normalizedPath: string; source: AiVaultProjectCandidateSource }

// On equal roots a live worktree or setup wins over a path a moved workspace left behind.
const SOURCE_RANK: Record<AiVaultProjectCandidateSource, number> = {
  worktree: 0,
  setup: 1,
  prior: 2
}

/** Longest root first, so the most specific project owns a nested session. */
export function compareProjectCandidates(left: OrderedCandidate, right: OrderedCandidate): number {
  return (
    right.normalizedPath.length - left.normalizedPath.length ||
    SOURCE_RANK[left.source] - SOURCE_RANK[right.source]
  )
}

/** On equal alias remainder a live root beats a moved workspace's old path. */
export function compareAliasedProjectCandidates(
  left: OrderedCandidate,
  right: OrderedCandidate
): number {
  return (
    Number(left.source === 'prior') - Number(right.source === 'prior') ||
    compareProjectCandidates(left, right)
  )
}
