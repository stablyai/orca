import type { ReactNode } from 'react'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import {
  parseGitHubIssueOrPRLink,
  type GitHubIssueOrPRLink
} from '#shared/github/repositories/links'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceAttachment } from '#shared/worktree/types'
import { getProvenWorkspaceReferenceIdentity } from '#shared/workspace-attachments/workspace-reference-identity'
import { matchWorkspaceReferenceReview } from '@/lib/workspace/references/workspace-reference-details'
import {
  githubLinkPreviewKey,
  loadGitHubLinkPreview,
  readGitHubLinkPreviewByKey
} from '@/components/native-chat/links/previews/native-chat-github-link-preview'
import { useNativeChatHoverPreview } from '@/components/native-chat/links/previews/use-native-chat-hover-preview'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import { ReferenceLabels } from './WorktreeCardReferenceRow'

export function getReviewLabels(
  repo: Repo | undefined,
  review: WorktreeCardPrDisplay | null,
  item?: WorkspaceAttachment
): ReactNode {
  if (!repo || repo.kind === 'folder' || review?.provider !== 'github' || !review.url) {
    return null
  }
  if (
    item &&
    (!getProvenWorkspaceReferenceIdentity(item) ||
      !matchWorkspaceReferenceReview(item, review) ||
      (item.taskSourceContext && item.taskSourceContext.hostId !== getRepoExecutionHostId(repo)))
  ) {
    return null
  }
  const link = parseGitHubIssueOrPRLink(review.url)
  const owner = 'githubRepository' in review && review.githubRepository
  if (
    link?.type !== 'pr' ||
    link.number !== review.number ||
    (owner && githubRepoIdentityKey(owner) !== githubRepoIdentityKey(link.slug))
  ) {
    return null
  }
  const key = githubLinkPreviewKey(repo, link)
  return <ReviewLabels key={key} previewKey={key} repo={repo} link={link} />
}

function ReviewLabels({
  previewKey,
  repo,
  link
}: {
  previewKey: string
  repo: Repo
  link: GitHubIssueOrPRLink
}): React.JSX.Element | null {
  const { state } = useNativeChatHoverPreview(
    previewKey,
    () => readGitHubLinkPreviewByKey(previewKey),
    () => loadGitHubLinkPreview(repo, link)
  )
  const labels = state.status === 'ready' && state.value.type === 'pr' ? state.value.labels : null
  return labels?.length ? <ReferenceLabels labels={labels} /> : null
}
