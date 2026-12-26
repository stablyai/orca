import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'

export type GitHubPatchWorkItemOptions = {
  /** Skips the same repo's row on another host. */
  repoHostId?: ExecutionHostId
  sourceContext?: TaskSourceContext | null
  ownerRepo?: GitHubOwnerRepo | null
}
