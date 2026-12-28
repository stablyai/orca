import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { PropertyChanges } from './pull-request-property-edits'
import { callSidebarGitHub } from './use-pull-request-sidebar-details'

/** Saves one batch on the repository's own host; throws the provider's reason when refused. */
export async function updateHostedReviewLabels(
  repo: Repo,
  target: HostedReviewPropertiesParams['target'],
  { add, remove }: PropertyChanges<HostedReviewLabel>
): Promise<void> {
  const updates = {
    addLabels: add.map(({ name }) => name),
    removeLabels: remove.map(({ name }) => name)
  }
  const repoOwnerExecutionHostId = getRepoExecutionHostId(repo)
  const result =
    target.provider === 'gitlab'
      ? await gitLabApiFor({ repoPath: repo.path, repoOwnerExecutionHostId }).updateMR({
          repoPath: repo.path,
          repoId: repo.id,
          iid: target.number,
          projectRef: target.projectRef,
          updates
        })
      : await callSidebarGitHub(
          repo,
          'github.updateIssue',
          { number: target.number, updates },
          window.api.gh.updateIssue,
          { ownerRepo: target.prRepo }
        )
  if (!result.ok) {
    throw new Error(codeHostErrorText(result))
  }
  if (target.provider === 'github') {
    notifyWorkItemDetailsMutation(
      { repoPath: repo.path, repoId: repo.id, type: 'pr', number: target.number },
      { local: parseRoutableExecutionHostId(repoOwnerExecutionHostId)?.kind !== 'runtime' }
    )
  }
}
