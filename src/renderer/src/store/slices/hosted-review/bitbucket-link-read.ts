import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { reviewRepositoryMatchesWorkspace } from '@/lib/source-control/review/review-owner'
import { getHostedReviewLinkMutationGeneration } from '../worktrees/metadata/hosted-review-link-mutation'
import { worktreeCopyOwnerKey } from '../worktrees/metadata/worktree-copy-review-clear'

type State = Pick<AppState, 'worktreesByRepo' | 'detectedWorktreesByRepo'>

export function captureBitbucketLinkRead(state: State, repo: Repo | undefined, branch: string) {
  const rows = (current: State) =>
    repo
      ? [
          ...(selectWorktreesByRepo(current)[repo.id] ?? []),
          ...(selectDetectedWorktreesByRepo(current)[repo.id]?.worktrees ?? [])
        ].filter(
          (row) =>
            row.branch.replace(/^refs\/heads\//, '') === branch.replace(/^refs\/heads\//, '') &&
            reviewRepositoryMatchesWorkspace(repo, row)
        )
      : []
  const started = rows(state).map((row) => ({
    id: row.id,
    owner: worktreeCopyOwnerKey(row),
    identity: row.identity?.key,
    instanceId: row.instanceId,
    generation: getHostedReviewLinkMutationGeneration(row.id, row)
  }))
  return (current: State): boolean => {
    const currentRows = rows(current)
    return started.every((start) =>
      currentRows.some(
        (row) =>
          row.id === start.id &&
          worktreeCopyOwnerKey(row) === start.owner &&
          (!start.identity || row.identity?.key === start.identity) &&
          (!start.instanceId || row.instanceId === start.instanceId) &&
          getHostedReviewLinkMutationGeneration(row.id, row) === start.generation
      )
    )
  }
}
