import { BoundedMap } from '#shared/collections/bounded-map'

type UnknownFork = { branchName: string; headSha: string }

// The start point knows the PR's branch name; a create request can't tell it from a name the user typed.
const unknownForks = new BoundedMap<string, UnknownFork>({ maxEntries: 64 })

const keyOf = (repoPath: string, prNumber: number): string => `${prNumber}\0${repoPath}`

/** `fork` is null once the host can find where the PR's branch lives. */
export function recordPullRequestForkLookup(
  repoPath: string,
  prNumber: number,
  fork: UnknownFork | null
): void {
  if (fork) {
    unknownForks.set(keyOf(repoPath, prNumber), fork)
  } else {
    unknownForks.delete(keyOf(repoPath, prNumber))
  }
}

/** Whether this create checks out the PR's branch of such a fork; a branch the user named is theirs. */
export function createsBranchOfUnknownFork(
  repoPath: string,
  review: { linkedPR?: number | null; baseBranch?: string; branchNameOverride?: string }
): boolean {
  const { linkedPR, baseBranch, branchNameOverride } = review
  const fork = linkedPR == null ? undefined : unknownForks.get(keyOf(repoPath, linkedPR))
  return (
    fork !== undefined &&
    baseBranch === fork.headSha &&
    (branchNameOverride === undefined || branchNameOverride === fork.branchName)
  )
}
