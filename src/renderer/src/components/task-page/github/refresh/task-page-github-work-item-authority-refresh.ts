import {
  parseTaskPageGitHubItemKey,
  taskPageGitHubFamilyDirtyKey
} from '@/store/github/task-records/task-page-github-work-item-mutation-keys'
import {
  clearConfirmedAuthorityForItem,
  deleteConfirmedListSnapshot,
  deleteStickyHideEntry,
  getConfirmedListSnapshot,
  getStickyHideEntry,
  getTaskPageGitHubConfirmedAuthorityItemKeys,
  hasPendingTaskPageGitHubOpsForItem,
  listPendingTaskPageGitHubOpsForItem,
  notifyTaskPageGitHubMutationRegistry,
  resolveItemSourceScope,
  updateSoftHiddenItemKey
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import {
  deleteLastConfirmedClientValue,
  getLastConfirmedClientValue
} from '@/store/github/task-records/task-page-github-confirmed-client-values'
import { getQuietRevalidateState } from '@/store/github/task-records/task-page-github-work-item-quiet-state'
import { MAX_LAG_TRAILS } from './task-page-github-work-item-quiet-adopt'

const AUTHORITY_FAMILIES = ['state', 'autoMerge', 'assignees', 'reviewRequests'] as const

export function clearTaskPageGitHubAuthorityAbsentFromLoadedItems(
  loadedItemKeys: ReadonlySet<string>
): void {
  let changed = false
  for (const itemKey of getTaskPageGitHubConfirmedAuthorityItemKeys()) {
    if (loadedItemKeys.has(itemKey)) {
      continue
    }
    const { repoKey, itemId } = parseTaskPageGitHubItemKey(itemKey)
    if (hasPendingTaskPageGitHubOpsForItem(repoKey, itemId)) {
      continue
    }
    clearConfirmedAuthorityForItem(repoKey, itemId)
    deleteStickyHideEntry(itemKey)
    updateSoftHiddenItemKey(itemKey, false)
    changed = true
  }
  if (changed) {
    notifyTaskPageGitHubMutationRegistry()
  }
}

export function getTaskPageGitHubRevalidatableAuthorityItemKeys(
  queryKey: string
): ReadonlySet<string> {
  const keys = new Set<string>()
  const quiet = getQuietRevalidateState(queryKey)
  for (const itemKey of getTaskPageGitHubConfirmedAuthorityItemKeys()) {
    if (!itemKey.includes('\0')) {
      continue
    }
    const { repoKey, itemId } = parseTaskPageGitHubItemKey(itemKey)
    const sourceScope = resolveItemSourceScope(repoKey, itemId)
    const activeFamilies = AUTHORITY_FAMILIES.filter((family) =>
      family === 'assignees' || family === 'reviewRequests'
        ? getConfirmedListSnapshot(sourceScope, repoKey, itemId, family) !== undefined
        : getLastConfirmedClientValue(sourceScope, repoKey, itemId, family) !== undefined
    )
    if (
      activeFamilies.some(
        (family) =>
          (quiet?.lagSkipAttempts.get(taskPageGitHubFamilyDirtyKey(itemKey, family)) ?? 0) <
          MAX_LAG_TRAILS
      )
    ) {
      keys.add(itemKey)
    }
  }
  return keys
}

export function clearTaskPageGitHubAuthorityThroughGeneration(
  queryKey: string,
  generation: number
): void {
  const quiet = getQuietRevalidateState(queryKey)
  for (const itemKey of getTaskPageGitHubConfirmedAuthorityItemKeys()) {
    const { repoKey, itemId } = parseTaskPageGitHubItemKey(itemKey)
    const sourceScope = resolveItemSourceScope(repoKey, itemId)
    for (const family of AUTHORITY_FAMILIES) {
      const dirtyAt = quiet?.familyDirtyAt.get(taskPageGitHubFamilyDirtyKey(itemKey, family)) ?? 0
      if (dirtyAt > generation) {
        continue
      }
      if (family === 'assignees' || family === 'reviewRequests') {
        deleteConfirmedListSnapshot(sourceScope, repoKey, itemId, family)
      } else {
        deleteLastConfirmedClientValue(sourceScope, repoKey, itemId, family)
      }
    }
    const hasMembershipAuthority =
      getLastConfirmedClientValue(sourceScope, repoKey, itemId, 'state') !== undefined ||
      getConfirmedListSnapshot(sourceScope, repoKey, itemId, 'assignees') !== undefined ||
      getConfirmedListSnapshot(sourceScope, repoKey, itemId, 'reviewRequests') !== undefined
    const hasPendingMembership = listPendingTaskPageGitHubOpsForItem(repoKey, itemId).some(
      (op) => op.listOp !== undefined || op.key.opKey === 'state' || op.key.opKey === 'merge'
    )
    if (!hasMembershipAuthority && !hasPendingMembership) {
      if (getStickyHideEntry(itemKey)?.queryKey === queryKey) {
        deleteStickyHideEntry(itemKey)
      }
      if (!hasPendingTaskPageGitHubOpsForItem(repoKey, itemId)) {
        updateSoftHiddenItemKey(itemKey, false)
      }
    }
  }
  notifyTaskPageGitHubMutationRegistry()
}
