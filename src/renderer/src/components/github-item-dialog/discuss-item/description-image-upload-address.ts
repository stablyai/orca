import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { githubCommentImageUploadAddress } from '@/components/github/github-comment-image-upload-address'
import type { GitHubImageUploadAddress } from '@/components/github/github-image-upload'
import { getGitHubMutationTarget } from '@/components/github/github-work-item-mutation-target'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import type { GitHubItemDialogProjectOrigin } from '../load-item-details/github-item-dialog-types'

/** Where an image pasted into the description goes: the repository its save writes to. */
export function descriptionImageUploadAddress({
  item,
  repoPath,
  sourceContext,
  projectOrigin,
  prRepo,
  itemRepo
}: {
  item: GitHubWorkItem
  repoPath: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubItemDialogProjectOrigin | undefined
  prRepo: GitHubRepositoryIdentity | null
  itemRepo: GitHubRepositoryIdentity | null
}): GitHubImageUploadAddress {
  const repo = prRepo ?? itemRepo
  if ((item.type === 'pr' || projectOrigin) && repo) {
    return {
      runtime:
        sourceContext?.provider === 'github'
          ? taskSourceRuntimeTarget(sourceContext)
          : getGitHubMutationTarget(item.repoId, projectOrigin),
      target: { kind: 'slug', ...repo, wakeWslDistro: true }
    }
  }
  return githubCommentImageUploadAddress({
    repoPath: repoPath ?? '',
    repoId: item.repoId,
    sourceContext,
    type: item.type,
    prRepo
  })
}
