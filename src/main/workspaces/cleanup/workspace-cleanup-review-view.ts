import type { Worktree } from '../../../shared/worktree/types'

export type WorktreeReviewView = Pick<
  Worktree,
  | 'branch'
  | 'linkedPR'
  | 'suppressedGitHubPR'
  | 'linkedItems'
  | 'linkedWorkItem'
  | 'linkedTaskSourceContext'
  | 'linkedGitLabMR'
  | 'linkedBitbucketPR'
  | 'linkedAzureDevOpsPR'
  | 'linkedGiteaPR'
>

export function toWorktreeReviewView(
  branch: string,
  meta: Partial<Omit<WorktreeReviewView, 'branch'>> | undefined
): WorktreeReviewView {
  return {
    branch,
    linkedPR: meta?.linkedPR ?? null,
    suppressedGitHubPR: meta?.suppressedGitHubPR,
    linkedItems: meta?.linkedItems,
    linkedWorkItem: meta?.linkedWorkItem,
    linkedTaskSourceContext: meta?.linkedTaskSourceContext,
    linkedGitLabMR: meta?.linkedGitLabMR,
    linkedBitbucketPR: meta?.linkedBitbucketPR,
    linkedAzureDevOpsPR: meta?.linkedAzureDevOpsPR,
    linkedGiteaPR: meta?.linkedGiteaPR
  }
}
