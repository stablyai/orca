import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import type { MergedPRHeadRelationship } from '../../pull-requests/refresh/merged-pr-commit-membership'
import { mergedPRHeadMembership } from '../../pull-requests/refresh/merged-pr-head-membership'
import type { ImplicitDefaultBranchPRContext } from './implicit-default-branch-pr'
import {
  getCurrentHeadOid,
  isMergedImplicitPR,
  shouldHideMergedImplicitPR,
  type PullRequestLookupData
} from './pull-request-lookup-data'

type MergedPRHeadCheck = {
  relationship: (
    candidate: PullRequestLookupData,
    candidateRepo: OwnerRepo | null,
    headOid: string | null
  ) => Promise<MergedPRHeadRelationship>
  /** Whether an unlinked merged PR has nothing to do with the worktree's current commit. */
  hidesMergedPR: (
    candidate: PullRequestLookupData,
    candidateRepo: OwnerRepo | null
  ) => Promise<boolean>
  /** The worktree commit a merged PR was last shown to contain. */
  confirmedContainedOid: () => string | null
}

/** Compares merged PRs with the worktree's current commit, for one lookup. */
export function createMergedPRHeadCheck(
  context: ImplicitDefaultBranchPRContext,
  explicitCurrentHeadOid: string | null
): MergedPRHeadCheck {
  const { linkedPRNumber, repoPath, connectionId, localGitOptions, ghOptions } = context
  let currentHeadOid = explicitCurrentHeadOid
  let confirmedContainedOid: string | null = null

  const relationship: MergedPRHeadCheck['relationship'] = async (
    candidate,
    candidateRepo,
    headOid
  ) => {
    if (!candidateRepo || !headOid) {
      return 'unknown'
    }
    const membership = await mergedPRHeadMembership({
      ownerRepo: candidateRepo,
      prNumber: candidate.number,
      prHeadOid: candidate.headRefOid,
      baseRefName: candidate.baseRefName,
      headOid,
      ghOptions,
      repoPath,
      connectionId,
      localGitOptions
    })
    if (membership === 'contained') {
      confirmedContainedOid = headOid
    }
    return membership
  }

  return {
    relationship,
    async hidesMergedPR(candidate, candidateRepo) {
      // A checked-out branch already accepts a merged PR only at its exact head.
      if (context.checkedOut != null || !isMergedImplicitPR(candidate, linkedPRNumber)) {
        return false
      }
      // Only without a worktree head: the main repo's HEAD can differ from a secondary worktree's.
      currentHeadOid ??= await getCurrentHeadOid(repoPath, connectionId, localGitOptions)
      if (!shouldHideMergedImplicitPR(candidate, linkedPRNumber, currentHeadOid)) {
        return false
      }
      // Historical association keeps the review visible without granting cleanup containment proof.
      return !['contained', 'associated'].includes(
        await relationship(candidate, candidateRepo, currentHeadOid)
      )
    },
    confirmedContainedOid: () => confirmedContainedOid
  }
}
