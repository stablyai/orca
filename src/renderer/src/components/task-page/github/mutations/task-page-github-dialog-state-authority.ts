import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { TaskPageGitHubRepoKey } from '@/store/github/task-records/task-page-github-work-item-registry-types'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../../shared/github/repositories/repository-identity'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../../../../shared/work-items/task-source-context'
import {
  deleteLastConfirmedClientValue,
  getLastConfirmedClientValue
} from '@/store/github/task-records/task-page-github-confirmed-client-values'
import {
  getTaskPageGitHubMutationQueryKey,
  notifyTaskPageGitHubMutationRegistry,
  setLastConfirmedClientValue
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import { markTaskPageGitHubFamiliesDirty } from '@/store/github/task-records/task-page-github-work-item-quiet-state'
import {
  taskPageGitHubRepoKey,
  taskPageGitHubItemKey
} from '@/store/github/task-records/task-page-github-work-item-mutation-keys'

function markStateFamilyDirty(repoKey: TaskPageGitHubRepoKey, itemId: string): void {
  const queryKey = getTaskPageGitHubMutationQueryKey()
  if (queryKey !== null) {
    markTaskPageGitHubFamiliesDirty(queryKey, taskPageGitHubItemKey(repoKey, itemId), ['state'])
  }
}

/** Hold confirmed dialog state in the registry until search catches up; matching quiet adoption releases it so external reverts can win. */
export function assertTaskPageGitHubDialogStateAuthority(args: {
  repoId: string
  /** The host that returned the row; undefined for a row that names none. */
  repoHostId: ExecutionHostId | undefined
  itemId: string
  state: GitHubWorkItem['state']
  sourceContext?: TaskSourceContext | null
  ownerRepo?: GitHubOwnerRepo | null
}): { revert: () => boolean } {
  const sourceScope =
    args.sourceContext?.provider === 'github' ? getTaskSourceCacheScope(args.sourceContext) : null
  const repoKey = taskPageGitHubRepoKey(args)
  const previous = getLastConfirmedClientValue(
    sourceScope,
    repoKey,
    args.itemId,
    'state',
    args.ownerRepo
  )
  setLastConfirmedClientValue(
    sourceScope,
    repoKey,
    args.itemId,
    'state',
    args.state,
    args.ownerRepo
  )
  markStateFamilyDirty(repoKey, args.itemId)
  notifyTaskPageGitHubMutationRegistry()
  return {
    revert: () => {
      const current = getLastConfirmedClientValue(
        sourceScope,
        repoKey,
        args.itemId,
        'state',
        args.ownerRepo
      )
      // A matching search adopt or newer mutation owns the state now.
      if (current !== args.state) {
        return false
      }
      if (previous === undefined) {
        deleteLastConfirmedClientValue(sourceScope, repoKey, args.itemId, 'state', args.ownerRepo)
      } else {
        setLastConfirmedClientValue(
          sourceScope,
          repoKey,
          args.itemId,
          'state',
          previous,
          args.ownerRepo
        )
      }
      markStateFamilyDirty(repoKey, args.itemId)
      notifyTaskPageGitHubMutationRegistry()
      return true
    }
  }
}
