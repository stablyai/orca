import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import type { WorkspaceAttachmentMutation } from '../../../../../../shared/workspace-attachments/workspace-attachment-mutation'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

type WorktreeReviewLink = Partial<{
  linkedPR: number
  linkedGitLabMR: number
  linkedBitbucketPR: number
  linkedAzureDevOpsPR: number
  linkedGiteaPR: number
}>

type HostedReviewLookupLink = Partial<{
  linkedGitHubPR: number
  linkedGitLabMR: number
  linkedBitbucketPR: number
  linkedAzureDevOpsPR: number
  linkedGiteaPR: number
}>

export type CreatedHostedReviewLink = {
  worktree: WorktreeReviewLink &
    WorkspaceAttachmentMutation & { linkedItems?: WorkspaceAttachment[] }
  lookup: HostedReviewLookupLink & { linkedGitCodePRUrl?: string }
}

export function resolveCreatedHostedReviewLink(
  provider: HostedReviewProvider,
  number: number,
  url: string,
  repoId: string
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
    case 'gitcode':
      return {
        worktree: {
          linkedItemsBase: [],
          linkedItems: [{ provider, type: 'pr', number, url, repoId }]
        },
        lookup: { linkedGitCodePRUrl: url }
      }
    case 'gitea':
      return { worktree: { linkedGiteaPR: number }, lookup: { linkedGiteaPR: number } }
    case 'bitbucket':
      return { worktree: { linkedBitbucketPR: number }, lookup: { linkedBitbucketPR: number } }
    case 'unsupported':
      return { worktree: {}, lookup: {} }
  }
}
