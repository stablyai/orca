import type { TaskPageGitHubRepoKey } from '@/store/github/task-records/task-page-github-work-item-registry-types'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { parseGitHubIssueOrPRLink } from '../../../../../../shared/github/repositories/links'
import {
  loginSetOfUsers,
  loginSetsEqual
} from '../mutations/task-page-github-work-item-mutation-patches'
import {
  familiesFromPendingOp,
  freezeTaskPageGitHubUsers
} from '../mutations/task-page-github-work-item-mutation-composition'
import {
  getConfirmedListSnapshot,
  listPendingTaskPageGitHubOpsForItem,
  deleteConfirmedListSnapshot
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import {
  getLastConfirmedClientValue,
  deleteLastConfirmedClientValue
} from '@/store/github/task-records/task-page-github-confirmed-client-values'
import { getOrCreateQuietRevalidateState } from '@/store/github/task-records/task-page-github-work-item-quiet-state'
import {
  taskPageGitHubRepoKey,
  taskPageGitHubFamilyDirtyKey,
  taskPageGitHubItemKey
} from '@/store/github/task-records/task-page-github-work-item-mutation-keys'
import type { TaskPageGitHubPatchWorkItem } from '../mutations/task-page-github-work-item-mutation-types'

export const MAX_LAG_TRAILS = 5
export const LAG_WALL_BUDGET_MS = 90_000
export const LAG_BACKOFF_MS = [500, 1000, 2000, 4000, 8000] as const

function hasPendingForFamily(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: string
): boolean {
  for (const op of listPendingTaskPageGitHubOpsForItem(repoKey, itemId, sourceScope)) {
    if (op.listOp?.family === family) {
      return true
    }
    if (!op.listOp && familiesFromPendingOp(op).includes(family)) {
      return true
    }
  }
  return false
}

/** Adopt search field by field without regressing confirmed values; never force-accept lagging data. */
export function adoptQuietSearchFieldsForItem(args: {
  item: GitHubWorkItem
  serverItem: GitHubWorkItem
  sourceScope: string | null
  queryKey: string
  fetchStartedAtGeneration: number
  patchWorkItem: TaskPageGitHubPatchWorkItem
  sourceContext?: TaskSourceContext | null
}): { needTrailing: boolean } {
  const state = getOrCreateQuietRevalidateState(args.queryKey)
  const itemKey = taskPageGitHubItemKey(taskPageGitHubRepoKey(args.item), args.item.id)
  const ownerRepo = parseGitHubIssueOrPRLink(args.item.url)?.slug ?? null
  let needTrailing = false
  const G0 = args.fetchStartedAtGeneration
  const tryFamily = (
    family: string,
    adopt: () => void,
    matches: () => boolean,
    hasClientAuthority: () => boolean,
    releaseClientAuthority: () => void
  ): void => {
    if (
      hasPendingForFamily(args.sourceScope, taskPageGitHubRepoKey(args.item), args.item.id, family)
    ) {
      return
    }
    const dirtyAt = state.familyDirtyAt.get(taskPageGitHubFamilyDirtyKey(itemKey, family)) ?? 0
    if (dirtyAt > G0) {
      needTrailing = true
      return
    }
    const hasAuthority = hasClientAuthority()
    if (hasAuthority && !matches()) {
      const lagKey = taskPageGitHubFamilyDirtyKey(itemKey, family)
      const attempts = (state.lagSkipAttempts.get(lagKey) ?? 0) + 1
      state.lagSkipAttempts.set(lagKey, attempts)
      const wallExceeded = Date.now() - state.lastConfirmAt > LAG_WALL_BUDGET_MS
      if (attempts < MAX_LAG_TRAILS && !wallExceeded) {
        needTrailing = true
      }
      // Never force-accept lagging search.
      return
    }
    adopt()
    if (hasAuthority) {
      releaseClientAuthority()
    }
    state.lagSkipAttempts.delete(taskPageGitHubFamilyDirtyKey(itemKey, family))
  }
  tryFamily(
    'state',
    () => {
      const { state, type, stateReason } = args.serverItem
      args.patchWorkItem(
        args.item.id,
        type === 'issue' ? { state, stateReason } : { state },
        args.item.repoId,
        { sourceContext: args.sourceContext, ownerRepo, repoHostId: args.item.repoHostId }
      )
    },
    () => {
      const last = getLastConfirmedClientValue(
        args.sourceScope,
        taskPageGitHubRepoKey(args.item),
        args.item.id,
        'state',
        ownerRepo
      )
      return last === undefined || args.serverItem.state === last
    },
    () =>
      getLastConfirmedClientValue(
        args.sourceScope,
        taskPageGitHubRepoKey(args.item),
        args.item.id,
        'state',
        ownerRepo
      ) !== undefined,
    () =>
      deleteLastConfirmedClientValue(
        args.sourceScope,
        taskPageGitHubRepoKey(args.item),
        args.item.id,
        'state',
        ownerRepo
      )
  )
  tryFamily(
    'autoMerge',
    () => {
      args.patchWorkItem(
        args.item.id,
        { autoMergeEnabled: args.serverItem.autoMergeEnabled },
        args.item.repoId,
        { sourceContext: args.sourceContext, ownerRepo, repoHostId: args.item.repoHostId }
      )
    },
    () => {
      const last = getLastConfirmedClientValue(
        args.sourceScope,
        taskPageGitHubRepoKey(args.item),
        args.item.id,
        'autoMerge'
      )
      return last === undefined || args.serverItem.autoMergeEnabled === last
    },
    () =>
      getLastConfirmedClientValue(
        args.sourceScope,
        taskPageGitHubRepoKey(args.item),
        args.item.id,
        'autoMerge'
      ) !== undefined,
    () =>
      deleteLastConfirmedClientValue(
        args.sourceScope,
        taskPageGitHubRepoKey(args.item),
        args.item.id,
        'autoMerge'
      )
  )
  for (const family of ['assignees', 'reviewRequests'] as const) {
    const serverListValue =
      family === 'assignees' ? args.serverItem.assignees : args.serverItem.reviewRequests
    if (serverListValue === undefined) {
      continue
    }
    tryFamily(
      family,
      () => {
        const serverList = freezeTaskPageGitHubUsers(serverListValue)
        args.patchWorkItem(
          args.item.id,
          family === 'assignees' ? { assignees: serverList } : { reviewRequests: serverList },
          args.item.repoId,
          { sourceContext: args.sourceContext, ownerRepo, repoHostId: args.item.repoHostId }
        )
      },
      () => {
        const snapshot = getConfirmedListSnapshot(
          args.sourceScope,
          taskPageGitHubRepoKey(args.item),
          args.item.id,
          family
        )
        if (!snapshot) {
          return true
        }
        return loginSetsEqual(loginSetOfUsers(snapshot), loginSetOfUsers(serverListValue))
      },
      () =>
        getConfirmedListSnapshot(
          args.sourceScope,
          taskPageGitHubRepoKey(args.item),
          args.item.id,
          family
        ) !== undefined,
      () =>
        deleteConfirmedListSnapshot(
          args.sourceScope,
          taskPageGitHubRepoKey(args.item),
          args.item.id,
          family
        )
    )
  }
  return { needTrailing }
}
