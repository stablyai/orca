import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import {
  hostedReviewForBranchReply,
  type HostedReviewForBranchReply
} from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { readHostedReviewForBranch } from '../../../source-control/hosted-review'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import { getStoredRepoExecutionHostId } from '../../../workspaces/execution-host/repo-execution-host'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'

export type RuntimeHostedReviewForBranchArgs = {
  repoSelector: string
  branch: string
  admissionTier?: GitAdmissionTier
  currentHeadOid?: string | null
  active?: boolean
  force?: boolean
  userRefresh?: boolean
  reportReadOutcome?: boolean
  linkedGitHubPR?: number | null
  fallbackGitHubPR?: number | null
  linkedGitLabMR?: number | null
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
  linkedAtomGitPR?: number | null
  /** A user's Refresh; a poll or open never starts a stopped WSL distro (E9). */
  wakeWslDistro?: boolean
}

/** Sidebar cards and phones poll this for every provider, and gh/glab in WSL would boot it. */
export async function readRuntimeHostedReviewForBranch(
  repo: Repo,
  args: RuntimeHostedReviewForBranchArgs,
  deps: {
    getExecutionOptions: (
      repo: Repo,
      admissionTier?: GitAdmissionTier
    ) => HostedReviewExecutionOptions | undefined
    recordCreated: (repoId: string, number: number, url: string) => void
  }
): Promise<HostedReviewForBranchReply> {
  const executionOptions = deps.getExecutionOptions(repo, args.admissionTier ?? 'background')
  const read = await guardWslUncPathAccess(
    repo.path,
    () =>
      readHostedReviewForBranch({
        repoPath: repo.path,
        executionHostId: getStoredRepoExecutionHostId(repo),
        branch: args.branch,
        currentHeadOid: args.currentHeadOid ?? null,
        ...(args.active === true ? { active: true } : {}),
        ...(args.force === true ? { force: true } : {}),
        ...(args.userRefresh === true ? { userRefresh: true } : {}),
        linkedGitHubPR: args.linkedGitHubPR ?? null,
        fallbackGitHubPR: args.linkedGitHubPR == null ? (args.fallbackGitHubPR ?? null) : null,
        linkedGitLabMR: args.linkedGitLabMR ?? null,
        linkedBitbucketPR: args.linkedBitbucketPR ?? null,
        linkedAzureDevOpsPR: args.linkedAzureDevOpsPR ?? null,
        linkedGiteaPR: args.linkedGiteaPR ?? null,
        linkedAtomGitPR: args.linkedAtomGitPR ?? null,
        ...executionOptions
      }),
    {
      wake: args.wakeWslDistro === true,
      wslDistro: executionOptions?.localGitExecOptions?.wslDistro
    }
  )
  const review = read.review
  if (review?.provider === 'github') {
    deps.recordCreated(repo.id, review.number, review.url)
  }
  return hostedReviewForBranchReply(read, args.reportReadOutcome)
}
