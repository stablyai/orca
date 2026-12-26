import {
  clearLastConfirmedClientValues,
  deleteLastConfirmedClientValue,
  getLastConfirmedClientValue,
  setLastConfirmedClientValue as storeLastConfirmedClientValue
} from './task-page-github-confirmed-client-values'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type {
  PendingOp,
  StickyHideEntry,
  TaskPageGitHubListFamily,
  TaskPageGitHubMutationKey,
  TaskPageGitHubRepoKey
} from './task-page-github-work-item-registry-types'
import {
  parseTaskPageGitHubItemKey,
  serializeTaskPageGitHubMutationKey,
  taskPageGitHubItemKey,
  taskPageGitHubSnapshotKey
} from './task-page-github-work-item-mutation-keys'
import { clearTaskPageGitHubQuietStates } from './task-page-github-work-item-quiet-state'
import { createListenerSet } from '../../../../../shared/collections/listener-set'
const listeners = createListenerSet()
const pendingByKey = new Map<string, PendingOp>()
const generations = new Map<string, number>()
const confirmedSnapshots = new Map<string, GitHubAssignableUser[]>()
/** Remember source scope after pending clears so overlays can still resolve confirmed authority. */
const itemSourceScopeByItemKey = new Map<string, string | null>()
const stickyHideByItemKey = new Map<string, StickyHideEntry>()
const softHiddenItemKeys = new Set<string>()
let mutationQueryKey: string | null = null
export const subscribeTaskPageGitHubMutationRegistry = listeners.subscribe
export function notifyTaskPageGitHubMutationRegistry(): void {
  listeners.notify()
}
export function getTaskPageGitHubSoftHiddenItemKeys(): ReadonlySet<string> {
  return softHiddenItemKeys
}
export function getTaskPageGitHubConfirmedAuthorityItemKeys(): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const itemKey of itemSourceScopeByItemKey.keys()) {
    const { repoKey, itemId } = parseTaskPageGitHubItemKey(itemKey)
    if (hasConfirmedAuthorityForItem(repoKey, itemId)) {
      keys.add(itemKey)
    }
  }
  return keys
}
/** Hard refresh drops confirmed authority while retaining in-flight operations. */
export function clearTaskPageGitHubConfirmedAuthority(): void {
  confirmedSnapshots.clear()
  clearLastConfirmedClientValues()
  itemSourceScopeByItemKey.clear()
}
/** Clear query-scoped sticky hides and confirmed authority when the query/repo set changes. */
export function setTaskPageGitHubMutationQueryKey(queryKey: string): void {
  if (mutationQueryKey === queryKey) {
    return
  }
  mutationQueryKey = queryKey
  stickyHideByItemKey.clear()
  softHiddenItemKeys.clear()
  clearTaskPageGitHubConfirmedAuthority()
  // Bound per-query state growth; retain generation counters for live ops so staleness checks remain valid.
  clearTaskPageGitHubQuietStates()
  for (const serialized of generations.keys()) {
    if (!pendingByKey.has(serialized)) {
      generations.delete(serialized)
    }
  }
  notifyTaskPageGitHubMutationRegistry()
}
export function isTaskPageGitHubMutationQueryKeyCurrent(queryKey: string): boolean {
  return mutationQueryKey === queryKey
}
export function getTaskPageGitHubMutationQueryKey(): string | null {
  return mutationQueryKey
}
export function getPendingTaskPageGitHubOp(key: TaskPageGitHubMutationKey): PendingOp | undefined {
  return pendingByKey.get(serializeTaskPageGitHubMutationKey(key))
}
export function nextTaskPageGitHubMutationGeneration(key: TaskPageGitHubMutationKey): number {
  const serialized = serializeTaskPageGitHubMutationKey(key)
  const next = (generations.get(serialized) ?? 0) + 1
  generations.set(serialized, next)
  return next
}
export function setPendingTaskPageGitHubOp(op: PendingOp): void {
  const serialized = serializeTaskPageGitHubMutationKey(op.key)
  // Whole-field supersession abandons old pending values without rollback; list ops share entries only for matching per-login/batch keys.
  pendingByKey.set(serialized, op)
  rememberItemSourceScope(op.key.repoKey, op.key.itemId, op.key.sourceScope)
}

export function rememberItemSourceScope(
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  sourceScope: string | null
): void {
  itemSourceScopeByItemKey.set(taskPageGitHubItemKey(repoKey, itemId), sourceScope)
}

/** Resolve confirmed authority from live pending scope, then the last remembered begin/confirm scope. */
export function resolveItemSourceScope(
  repoKey: TaskPageGitHubRepoKey,
  itemId: string
): string | null {
  const fromPending = getSourceScopeFromPendingOps(repoKey, itemId)
  if (fromPending !== undefined) {
    return fromPending
  }
  const remembered = itemSourceScopeByItemKey.get(taskPageGitHubItemKey(repoKey, itemId))
  return remembered !== undefined ? remembered : null
}

export function hasConfirmedAuthorityForItem(
  repoKey: TaskPageGitHubRepoKey,
  itemId: string
): boolean {
  const sourceScope = resolveItemSourceScope(repoKey, itemId)
  return (
    getConfirmedListSnapshot(sourceScope, repoKey, itemId, 'assignees') !== undefined ||
    getConfirmedListSnapshot(sourceScope, repoKey, itemId, 'reviewRequests') !== undefined ||
    getLastConfirmedClientValue(sourceScope, repoKey, itemId, 'state') !== undefined ||
    getLastConfirmedClientValue(sourceScope, repoKey, itemId, 'autoMerge') !== undefined
  )
}
export function deletePendingTaskPageGitHubOp(
  key: TaskPageGitHubMutationKey
): PendingOp | undefined {
  const serialized = serializeTaskPageGitHubMutationKey(key)
  const existing = pendingByKey.get(serialized)
  if (existing) {
    pendingByKey.delete(serialized)
  }
  return existing
}
export function listPendingTaskPageGitHubOpsForItem(
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  sourceScope?: string | null
): PendingOp[] {
  const ops: PendingOp[] = []
  for (const op of pendingByKey.values()) {
    if (op.key.repoKey !== repoKey || op.key.itemId !== itemId) {
      continue
    }
    if (sourceScope !== undefined && op.key.sourceScope !== sourceScope) {
      continue
    }
    ops.push(op)
  }
  return ops.sort((a, b) => a.startedAt - b.startedAt)
}
export function hasPendingTaskPageGitHubOpsForItem(
  repoKey: TaskPageGitHubRepoKey,
  itemId: string
): boolean {
  for (const op of pendingByKey.values()) {
    if (op.key.repoKey === repoKey && op.key.itemId === itemId) {
      return true
    }
  }
  return false
}
export function getSourceScopeFromPendingOps(
  repoKey: TaskPageGitHubRepoKey,
  itemId: string
): string | null | undefined {
  for (const op of pendingByKey.values()) {
    if (op.key.repoKey === repoKey && op.key.itemId === itemId) {
      return op.key.sourceScope
    }
  }
  return undefined
}
export function getConfirmedListSnapshot(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: TaskPageGitHubListFamily
): GitHubAssignableUser[] | undefined {
  return confirmedSnapshots.get(taskPageGitHubSnapshotKey(sourceScope, repoKey, itemId, family))
}
export function setConfirmedListSnapshot(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: TaskPageGitHubListFamily,
  users: readonly GitHubAssignableUser[]
): void {
  rememberItemSourceScope(repoKey, itemId, sourceScope)
  confirmedSnapshots.set(taskPageGitHubSnapshotKey(sourceScope, repoKey, itemId, family), [
    ...users
  ])
}
export function deleteConfirmedListSnapshot(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: TaskPageGitHubListFamily
): void {
  confirmedSnapshots.delete(taskPageGitHubSnapshotKey(sourceScope, repoKey, itemId, family))
}
export function setLastConfirmedClientValue(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: string,
  value: unknown,
  ownerRepo?: GitHubOwnerRepo | null
): void {
  rememberItemSourceScope(repoKey, itemId, sourceScope)
  storeLastConfirmedClientValue(sourceScope, repoKey, itemId, family, value, ownerRepo)
}
export function clearConfirmedAuthorityForItem(
  repoKey: TaskPageGitHubRepoKey,
  itemId: string
): void {
  const sourceScope = resolveItemSourceScope(repoKey, itemId)
  deleteConfirmedListSnapshot(sourceScope, repoKey, itemId, 'assignees')
  deleteConfirmedListSnapshot(sourceScope, repoKey, itemId, 'reviewRequests')
  deleteLastConfirmedClientValue(sourceScope, repoKey, itemId, 'state')
  deleteLastConfirmedClientValue(sourceScope, repoKey, itemId, 'autoMerge')
}
export function getStickyHideEntry(itemKey: string): StickyHideEntry | undefined {
  return stickyHideByItemKey.get(itemKey)
}
export function setStickyHideEntry(entry: StickyHideEntry): void {
  stickyHideByItemKey.set(entry.itemKey, entry)
}
export function deleteStickyHideEntry(itemKey: string): void {
  stickyHideByItemKey.delete(itemKey)
}
export function getAllStickyHideEntries(): ReadonlyMap<string, StickyHideEntry> {
  return stickyHideByItemKey
}
export function setSoftHiddenItemKeys(keys: Iterable<string>): void {
  softHiddenItemKeys.clear()
  for (const key of keys) {
    softHiddenItemKeys.add(key)
  }
}
export function updateSoftHiddenItemKey(itemKey: string, hide: boolean): void {
  if (hide) {
    softHiddenItemKeys.add(itemKey)
  } else {
    softHiddenItemKeys.delete(itemKey)
  }
}
export function gcStickyHidesAbsentFromPages(
  pageItemKeys: ReadonlySet<string>,
  queryKey: string
): void {
  for (const [itemKey, entry] of stickyHideByItemKey) {
    if (entry.queryKey !== queryKey) {
      continue
    }
    if (!pageItemKeys.has(itemKey)) {
      stickyHideByItemKey.delete(itemKey)
      softHiddenItemKeys.delete(itemKey)
    }
  }
}
