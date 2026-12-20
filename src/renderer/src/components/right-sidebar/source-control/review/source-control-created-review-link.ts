import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'

type WorktreeReviewLink = Partial<{
  linkedPR: number
  linkedGitLabMR: number
  linkedBitbucketPR: number
  linkedAzureDevOpsPR: number
  linkedGiteaPR: number
  linkedItems: WorkspaceAttachment[]
}>

type HostedReviewLookupLink = Partial<{
  linkedGitHubPR: number
  linkedGitLabMR: number
  linkedBitbucketPR: number
  linkedAzureDevOpsPR: number
  linkedGiteaPR: number
  linkedGitCodePRUrl: string
}>

export type CreatedHostedReviewLink = {
  worktree: WorktreeReviewLink
  lookup: HostedReviewLookupLink
}

export function resolveCreatedHostedReviewLink(
  provider: HostedReviewProvider,
  number: number,
  url?: string,
  existingLinkedItems: readonly WorkspaceAttachment[] = []
): CreatedHostedReviewLink {
  switch (provider) {
    case 'github':
      return { worktree: { linkedPR: number }, lookup: { linkedGitHubPR: number } }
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
    case 'gitcode':
      return url
        ? {
            worktree: {
              linkedItems: [
                ...existingLinkedItems.filter(
                  (item) =>
                    item.provider !== 'gitcode' || (item.url !== url && item.number !== number)
                ),
                { provider: 'gitcode', type: 'pr', number, url }
              ]
            },
            lookup: { linkedGitCodePRUrl: url }
          }
        : { worktree: {}, lookup: {} }
    case 'unsupported':
      return { worktree: {}, lookup: {} }
  }
}
