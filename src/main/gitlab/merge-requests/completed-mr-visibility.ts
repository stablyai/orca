import { readCurrentReviewHead } from '../../source-control/review-current-head'
import { shouldHideMergedImplicitReview } from '../../source-control/branch-review-selection'
import type { HostedReviewLocalGitOptions } from '../../source-control/hosted-review-git-options'
import type { MRInfo } from '../../../shared/gitlab/gitlab-types'
import type { ProjectRef } from '../projects/project-ref-parser'
import { mergedMRContainsHead, mrCommitsIncludeHead } from './merged-mr-commit-membership'

/** Whether a merged or closed MR found by branch name no longer describes the branch. */
export async function isStaleCompletedImplicitMR(args: {
  repoPath: string
  project: ProjectRef
  info: MRInfo
  raw: { target_project_id?: number; project_id?: number; diff_refs?: unknown }
  currentHeadOid?: string | null
  connectionId?: string | null
  localGitOptions: HostedReviewLocalGitOptions
  userRefresh?: boolean
}): Promise<boolean> {
  const { info, raw } = args
  const commitMembershipArgs = (headOid: string) => {
    const targetProjectId = raw.target_project_id ?? raw.project_id
    if (!Number.isSafeInteger(targetProjectId) || !targetProjectId || targetProjectId <= 0) {
      throw new Error('Invalid GitLab target project identity')
    }
    return {
      repoPath: args.repoPath,
      project: args.project,
      targetProjectId,
      iid: info.number,
      headOid,
      revisionHeadSha: info.headSha,
      diffRefs: raw.diff_refs,
      connectionId: args.connectionId,
      localGitOptions: args.localGitOptions,
      userRefresh: args.userRefresh
    }
  }
  if (info.state === 'merged') {
    const currentHead =
      args.currentHeadOid?.trim() ||
      (await readCurrentReviewHead(args.repoPath, args.connectionId, args.localGitOptions))
    if (!shouldHideMergedImplicitReview(info.state, null, info.headSha, currentHead)) {
      return false
    }
    return (
      !currentHead ||
      (await mergedMRContainsHead({
        ...commitMembershipArgs(currentHead),
        baseRefName: info.baseRefName
      })) !== 'contained'
    )
  }
  // Why: a long-lived branch that moved past a closed MR is no longer that MR. Only the caller's
  // head is the branch's; repoPath's own HEAD may be another branch's checkout.
  const branchHead = args.currentHeadOid?.trim()
  if (info.state !== 'closed' || !branchHead || info.headSha === branchHead) {
    return false
  }
  try {
    return !(await mrCommitsIncludeHead(commitMembershipArgs(branchHead)))
  } catch {
    // An unreadable commit list keeps showing the closed MR rather than failing the lookup.
    return false
  }
}
