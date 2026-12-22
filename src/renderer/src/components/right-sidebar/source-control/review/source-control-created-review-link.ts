import type { GitPushTarget, WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import type { HostedReviewCreationEligibility } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { CreatedHostedReview } from './hosted-review-creation-state'

type WorktreeReviewLink = Partial<{
  linkedPR: number
  linkedGitLabMR: number
  linkedBitbucketPR: number
  linkedAzureDevOpsPR: number
  linkedGiteaPR: number
  linkedItems: WorkspaceAttachment[]
  linkedItemsBase: WorkspaceAttachment[]
  pushTarget: GitPushTarget
}>

type HostedReviewLookupLink = Partial<{
  linkedGitHubPR: number
  linkedGitLabMR: number
  linkedBitbucketPR: number
  linkedAzureDevOpsPR: number
  linkedGiteaPR: number
}>

export type CreatedHostedReviewLink = {
  worktree: WorktreeReviewLink
  lookup: HostedReviewLookupLink
}

export function resolveCreatedHostedReviewLink(
  { provider, number, url }: CreatedHostedReview,
  fork: HostedReviewCreationEligibility['fork'],
  branch: string
): CreatedHostedReviewLink {
  switch (provider) {
    case 'github':
      return {
        worktree: {
          linkedPR: number,
          // A fork's review lives in another repository, so its number alone cannot find it again.
          // The empty base adds this link and keeps the workspace's other links.
          ...(fork && {
            linkedItems: [{ provider: 'github', type: 'pr', number, url }],
            linkedItemsBase: [],
            // Without it, a lookup by number could push to the branch of another review in the fork.
            pushTarget: { remoteName: fork.remote, branchName: branch }
          })
        },
        lookup: { linkedGitHubPR: number }
      }
    case 'gitlab':
      return { worktree: { linkedGitLabMR: number }, lookup: { linkedGitLabMR: number } }
    case 'azure-devops':
      return {
        worktree: { linkedAzureDevOpsPR: number },
        lookup: { linkedAzureDevOpsPR: number }
      }
    case 'gitea':
      return { worktree: { linkedGiteaPR: number }, lookup: { linkedGiteaPR: number } }
    case 'bitbucket':
      return { worktree: { linkedBitbucketPR: number }, lookup: { linkedBitbucketPR: number } }
    case 'unsupported':
      return { worktree: {}, lookup: {} }
  }
}
