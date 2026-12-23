import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import type { GitLabMRFileContents, GitLabProjectRef } from '../../../../shared/gitlab/gitlab-types'
import type { GitLabMRFileContentsRequest } from './gitlab-mr-file-diff-load'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'

export function gitLabMRFileContentsReader(
  repoSelector: GitLabDialogRepoSelector | null,
  projectRef: GitLabProjectRef | null
): (request: GitLabMRFileContentsRequest, wakeWslDistro: boolean) => Promise<GitLabMRFileContents> {
  return (request, wakeWslDistro) =>
    repoSelector
      ? gitLabApiFor(repoSelector).mrFileContents({
          ...repoSelector,
          ...request,
          projectRef,
          ...(wakeWslDistro ? { wakeWslDistro: true } : {})
        })
      : Promise.reject(new Error('GitLab repository is unavailable.'))
}
