import { basename } from 'node:path'
import {
  hasLiveFullWindowOrFallback,
  type BroadcastableWindow
} from '../../../host/full-window-broadcast-port'
import type { WorktreeBaseCollectedChanges } from './worktree-base-directory-change-collector'
import type { WorktreeBaseWatchTarget } from './worktree-base-directory-event-filter'
import {
  refreshWorktreeHeadIdentities,
  type WorktreeHeadIdentityRefreshState
} from '../head-identity/worktree-head-identity-refresh'
import {
  EMPTY_HEAD_IDENTITY_SCOPE,
  FULL_HEAD_IDENTITY_SCOPE,
  mergeHeadIdentityScopes,
  type WorktreeHeadIdentityScope
} from '../head-identity/worktree-head-identity-scope'
import {
  allCachedWorktreePaths,
  cachedWorktreePathsForScope
} from '../head-identity/worktree-head-identity-cached-paths'
import { invalidateGitStatusReads } from '../../../git/source-control/git-read-cache-invalidation'
import {
  notifyWorktreeGitStatusMetadataChanged,
  notifyWorktreesChanged
} from '../../catalog/worktree-change-notifications'
import {
  notifyGitStatusChangedForRemoteClients,
  notifyWatchedWorktreeCatalogChanged,
  notifyWatchedWorktreeCatalogSettled,
  notifyWatchedWorktreeHeadsMoved,
  notifyWatchedWorktreeHeadsPatched
} from '../../catalog/watched-worktree-catalog-notification'
import { patchWorktreeCatalogHeads } from '../../catalog/repo-worktree-catalog-owner'
import { holdsWatchedWorktreeStructure } from '../../catalog/orca-worktree-mutation-echo'
import {
  invalidatedSinceWorktreeChange,
  nextWorktreeChangeSeq,
  runWorktreeChangeInvalidators
} from '../../catalog/worktree-change-invalidators'

export type WorktreeBaseNotificationWatch = WorktreeBaseWatchTarget & {
  mainWindow: BroadcastableWindow | null
  notifyTimer: ReturnType<typeof setTimeout> | null
  pendingStructureRepoIds: Set<string>
  pendingGitStatusRepoIds: Set<string>
  pendingHeadIdentityRepoIds: Set<string>
  pendingHeadMoveRepoIds: Set<string>
  pendingHeadIdentityScope: WorktreeHeadIdentityScope
  pendingGitStatusScope: WorktreeHeadIdentityScope
  headIdentityRefresh: WorktreeHeadIdentityRefreshState
  // The renderer ignores head-identity events under a runtime environment; its local rows refresh only by re-list.
  isRuntimeEnvironmentActive: () => boolean
  disposed: boolean
}

const WATCH_DEBOUNCE_MS = 250
// Latest arrival per repo of a watch's pending notices, in invalidation order.
const pendingArrivalSeqs = new WeakMap<WorktreeBaseNotificationWatch, Map<string, number>>()

export function clearPendingWorktreeBaseNotifications(watch: WorktreeBaseNotificationWatch): void {
  pendingArrivalSeqs.delete(watch)
  watch.pendingStructureRepoIds.clear()
  watch.pendingGitStatusRepoIds.clear()
  watch.pendingHeadIdentityRepoIds.clear()
  watch.pendingHeadMoveRepoIds.clear()
  watch.pendingHeadIdentityScope = EMPTY_HEAD_IDENTITY_SCOPE
  watch.pendingGitStatusScope = EMPTY_HEAD_IDENTITY_SCOPE
}

export function supportsWorktreeHeadIdentityRefresh(watch: WorktreeBaseNotificationWatch): boolean {
  return watch.kind === 'git-common'
}

// HEAD-only bursts can patch heads from spawn-free reads only where those reads reach the renderer's rows.
function headMovesNeedListing(watch: WorktreeBaseNotificationWatch): boolean {
  return (
    !supportsWorktreeHeadIdentityRefresh(watch) ||
    watch.isRuntimeEnvironmentActive() ||
    [...watch.repos.values()].some((config) => config.headMovesNeedListing === true)
  )
}

// Structural and unattributed bursts may touch any checkout of this common dir, but no other repo's.
function changedWorktreePaths(
  watch: WorktreeBaseNotificationWatch,
  structural: boolean,
  attributed: string[] | null
): string[] | null {
  if (!structural && attributed) {
    return attributed
  }
  if (!supportsWorktreeHeadIdentityRefresh(watch)) {
    return null
  }
  // Like the head reader: a primary checkout exists for `.git` or when an explicit checkout path was resolved.
  const hasPrimary =
    basename(watch.path) === '.git' ||
    [...watch.repos.values()].some((config) => Boolean(config.primaryCheckoutPath))
  return allCachedWorktreePaths(watch.headIdentityRefresh.cache, hasPrimary)
}

// Orca's own write and its echoes end in one listing; hold just its structure and the head moves that
// listing subsumes, while status and identity flow now. Held notices still take the full path.
function takeHeldStructure(watch: WorktreeBaseNotificationWatch): string[] {
  const held = [...watch.pendingStructureRepoIds].filter((repoId) =>
    holdsWatchedWorktreeStructure(repoId)
  )
  for (const repoId of held) {
    watch.pendingStructureRepoIds.delete(repoId)
    watch.pendingHeadMoveRepoIds.delete(repoId)
  }
  return held
}

function stampArrivals(
  watch: WorktreeBaseNotificationWatch,
  repoIds: readonly string[],
  seqFor: (repoId: string) => number
): void {
  if (repoIds.length === 0) {
    return
  }
  const seqs = pendingArrivalSeqs.get(watch) ?? new Map<string, number>()
  pendingArrivalSeqs.set(watch, seqs)
  for (const repoId of repoIds) {
    seqs.set(repoId, Math.max(seqs.get(repoId) ?? 0, seqFor(repoId)))
  }
}

// Held notices keep their arrival order and the pass's head scope, which may be a listing or overflow.
function requeueHeldStructure(
  watch: WorktreeBaseNotificationWatch,
  held: readonly string[],
  arrivals: ReadonlyMap<string, number> | undefined,
  headIdentityScope: WorktreeHeadIdentityScope
): void {
  stampArrivals(watch, held, (repoId) => arrivals?.get(repoId) ?? nextWorktreeChangeSeq())
  for (const repoId of held) {
    watch.pendingStructureRepoIds.add(repoId)
  }
  watch.pendingHeadIdentityScope = mergeHeadIdentityScopes(
    watch.pendingHeadIdentityScope,
    headIdentityScope
  )
  armWorktreeBaseNotification(watch)
}

function invalidatePendingCatalogChanges(
  watch: WorktreeBaseNotificationWatch,
  changes?: Partial<WorktreeBaseCollectedChanges>
): void {
  const structure = changes?.structureRepoIds
  const headIdentity = changes?.headIdentityRepoIds
  const headMoves = changes?.headMoveRepoIds
  if (
    watch.pendingStructureRepoIds.size === 0 &&
    watch.pendingHeadIdentityRepoIds.size === 0 &&
    watch.pendingHeadMoveRepoIds.size === 0 &&
    (structure?.length ?? 0) === 0 &&
    (headIdentity?.length ?? 0) === 0 &&
    (headMoves?.length ?? 0) === 0
  ) {
    return
  }
  const repoIds = new Set([
    ...watch.pendingStructureRepoIds,
    ...watch.pendingHeadIdentityRepoIds,
    ...watch.pendingHeadMoveRepoIds,
    ...(structure ?? []),
    ...(headIdentity ?? []),
    ...(headMoves ?? [])
  ])
  for (const repoId of repoIds) {
    runWorktreeChangeInvalidators(repoId)
  }
}

export function scheduleWorktreeBaseNotification(
  watch: WorktreeBaseNotificationWatch,
  changes: Partial<WorktreeBaseCollectedChanges>
): void {
  if (watch.disposed) {
    clearPendingWorktreeBaseNotifications(watch)
    return
  }
  if (!hasLiveFullWindowOrFallback(watch.mainWindow)) {
    invalidatePendingCatalogChanges(watch, changes)
    clearPendingWorktreeBaseNotifications(watch)
    return
  }
  const arrivalSeq = nextWorktreeChangeSeq()
  // Head moves can widen to a listing at flush, so they carry an arrival too.
  stampArrivals(
    watch,
    [...(changes.structureRepoIds ?? []), ...(changes.headMoveRepoIds ?? [])],
    () => arrivalSeq
  )
  for (const repoId of changes.structureRepoIds ?? []) {
    watch.pendingStructureRepoIds.add(repoId)
  }
  for (const repoId of changes.gitStatusRepoIds ?? []) {
    watch.pendingGitStatusRepoIds.add(repoId)
  }
  for (const repoId of changes.headIdentityRepoIds ?? []) {
    watch.pendingHeadIdentityRepoIds.add(repoId)
  }
  for (const repoId of changes.headMoveRepoIds ?? []) {
    watch.pendingHeadMoveRepoIds.add(repoId)
  }
  // Unattributed bursts lose knowledge; widen to all heads rather than narrowing to none.
  watch.pendingHeadIdentityScope = mergeHeadIdentityScopes(
    watch.pendingHeadIdentityScope,
    changes.headIdentityScope ?? FULL_HEAD_IDENTITY_SCOPE
  )
  watch.pendingGitStatusScope = mergeHeadIdentityScopes(
    watch.pendingGitStatusScope,
    changes.gitStatusScope ?? FULL_HEAD_IDENTITY_SCOPE
  )
  armWorktreeBaseNotification(watch)
}

function armWorktreeBaseNotification(watch: WorktreeBaseNotificationWatch): void {
  // Sustained churn joins the armed notification without postponing delivery.
  if (watch.notifyTimer) {
    return
  }
  watch.notifyTimer = setTimeout(() => {
    watch.notifyTimer = null
    if (watch.disposed) {
      clearPendingWorktreeBaseNotifications(watch)
      return
    }
    if (!hasLiveFullWindowOrFallback(watch.mainWindow)) {
      invalidatePendingCatalogChanges(watch)
      clearPendingWorktreeBaseNotifications(watch)
      return
    }
    const held = takeHeldStructure(watch)
    if (watch.pendingHeadMoveRepoIds.size > 0 && headMovesNeedListing(watch)) {
      for (const repoId of watch.pendingHeadMoveRepoIds) {
        watch.pendingStructureRepoIds.add(repoId)
      }
    }
    const pendingStructure = [...watch.pendingStructureRepoIds]
    const headMoveRepoIds = [...watch.pendingHeadMoveRepoIds].filter(
      (repoId) => !watch.pendingStructureRepoIds.has(repoId)
    )
    const hasHeadIdentity = watch.pendingHeadIdentityRepoIds.size > 0
    const sourceControlRepoIds = new Set(
      [...watch.pendingGitStatusRepoIds, ...watch.pendingHeadIdentityRepoIds].filter(
        (repoId) => !watch.pendingStructureRepoIds.has(repoId)
      )
    )
    const emitHeadIdentities = pendingStructure.length === 0
    const headIdentityScope = watch.pendingHeadIdentityScope
    // Resolve attribution before head refresh rewrites the memo; base watches remain unattributed.
    const gitStatusWorktreePaths = supportsWorktreeHeadIdentityRefresh(watch)
      ? cachedWorktreePathsForScope(watch.headIdentityRefresh.cache, watch.pendingGitStatusScope)
      : null
    const changedPaths = changedWorktreePaths(
      watch,
      pendingStructure.length > 0,
      gitStatusWorktreePaths
    )
    const arrivals = pendingArrivalSeqs.get(watch)
    clearPendingWorktreeBaseNotifications(watch)
    if (held.length > 0) {
      requeueHeldStructure(watch, held, arrivals, headIdentityScope)
    }
    if (pendingStructure.length > 0 || sourceControlRepoIds.size > 0) {
      // Staging can keep a file's status letters, and a phone's re-read must not join a read begun before the change.
      invalidateGitStatusReads(changedPaths)
    }
    for (const repoId of pendingStructure) {
      // Equivalent to main's full path when every invalidator already ran after this notice arrived.
      if (invalidatedSinceWorktreeChange(repoId, arrivals?.get(repoId) ?? Infinity)) {
        notifyWatchedWorktreeCatalogSettled(watch.mainWindow, repoId)
      } else {
        notifyWatchedWorktreeCatalogChanged(watch.mainWindow, repoId)
      }
      // The renderer re-reads status on worktrees:changed; phones' Changes doesn't, and HEAD or packed-refs moves arrive only here.
      notifyGitStatusChangedForRemoteClients(repoId, null)
    }
    for (const repoId of sourceControlRepoIds) {
      notifyWorktreeGitStatusMetadataChanged(watch.mainWindow, repoId, gitStatusWorktreePaths)
      notifyGitStatusChangedForRemoteClients(repoId, gitStatusWorktreePaths)
    }
    if (
      supportsWorktreeHeadIdentityRefresh(watch) &&
      (pendingStructure.length > 0 || hasHeadIdentity || headMoveRepoIds.length > 0)
    ) {
      void refreshWorktreeHeadIdentities(
        watch,
        watch.headIdentityRefresh,
        emitHeadIdentities,
        headIdentityScope,
        headMoveRepoIds.length > 0
          ? () => {
              // Unverified/failed head reads fall back to full invalidation + renderer re-list.
              for (const repoId of headMoveRepoIds) {
                notifyWatchedWorktreeHeadsMoved(repoId)
                notifyWorktreesChanged(watch.mainWindow, repoId)
              }
            }
          : undefined,
        headMoveRepoIds.length > 0
          ? (changed, fresh) => {
              // Patch cached catalog rows in place so HEAD-only moves keep #51984's adaptive TTL
              // and avoid wiping the sparse-checkout cache or re-arming metadata pruning.
              for (const repoId of headMoveRepoIds) {
                if (
                  (changed.length > 0 || fresh.length > 0) &&
                  patchWorktreeCatalogHeads(repoId, changed, fresh)
                ) {
                  notifyWatchedWorktreeHeadsPatched(repoId)
                } else {
                  notifyWatchedWorktreeHeadsMoved(repoId)
                }
              }
            }
          : undefined
      )
    } else {
      for (const repoId of headMoveRepoIds) {
        notifyWatchedWorktreeHeadsMoved(repoId)
      }
    }
  }, WATCH_DEBOUNCE_MS)
}
