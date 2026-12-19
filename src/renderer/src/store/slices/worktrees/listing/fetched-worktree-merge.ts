import { captureWorkspaceTerminalNoticeRemoval } from '../../../terminals/retirement/terminal-notice-removal'
import type { StateCreator } from 'zustand'
import { appliedWorktreeCatalogVersionPatch } from './worktree-catalog-version-state'
import {
  appliedWorktreeCatalogAuthorityPatch,
  usesCachedWorktreeIdentity
} from './worktree-catalog-absence'
import type { AppState } from '../../../types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { routeListingBranchSwitchesThroughGitIdentity } from './worktree-listing-branch-switch'
import {
  areDetectedWorktreeResultsEqual,
  worktreesDifferOnlyInSortOrder
} from './worktree-catalog-visibility'
import { catalogRowsEqual } from '../../../../lib/catalog-reconciliation/catalog-row-reconciliation'
import { mergeDetectedWorktreesForHost } from './detected-worktree-host-merge'
import {
  mergeWorktreesForHost,
  toVisibleWorktrees,
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from './worktree-host-ownership'
import { getRemovedWorktreeIdsAfterAuthoritativeScan } from './worktree-purge-ids'
import {
  hasBranchScopedHostedReviewContext,
  migrateHostedReviewLinkMutationGeneration,
  sanitizeHostedReviewLinksForBranchClears
} from '../metadata/hosted-review-link-mutation'
import {
  worktreeListingRefusal,
  type WorktreeListingMergeOutcome
} from './detected-worktree-refresh-admission'
import { buildWorktreePurgeState } from '../teardown/worktree-purge-state'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { preserveLocalSharedUnread } from '../../workspace-attention/shared-workspace-unread'
import { flushPurgedWorkspaceEdits } from '../teardown/removed-workspace-unsaved-files'
import { hostWorktreeTarget } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  forgetAuthoritativelyRemovedWorktrees,
  forgetPersistedWorktreeMetaForRemovals,
  rememberAuthoritativelyRemovedWorktrees
} from './authoritative-worktree-removal-memory'
import type { FencedWorktreeMergeArgs } from './worktree-slice-types'
import {
  preserveConcurrentDisplayName,
  preserveConcurrentManualOrder
} from './worktree-concurrent-field-preservation'
import {
  findMigratablePriorWorktreeIds,
  reconcilePriorWorktreeIdentities
} from './fetched-worktree-prior-identity-migration'
import { renameCombinedDiffViewOwner } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { migrateHugeRepoWarningDismissal } from '@/lib/source-control/warnings/source-control-huge-repo-warning-dismissals'

export function mergeFetchedWorktrees(
  _set: Parameters<StateCreator<AppState, [], [], WorktreeSlice>>[0],
  get: () => AppState,
  args: FencedWorktreeMergeArgs
): WorktreeListingMergeOutcome {
  let retireNotices: ((after: AppState) => void) | undefined
  let precomputedRemoved: { state: AppState; ids: string[] } | undefined
  if (args.purgeRemovedWorktrees !== false) {
    // Why before the updater: delayed views must commit text the purge may offer back.
    const state = get()
    const isAuthoritativeGit =
      args.refresh.result.authoritative && args.refresh.result.source === 'git'
    const migratablePriorIds = isAuthoritativeGit
      ? findMigratablePriorWorktreeIds(state, args.refresh.result.worktrees, args.hostId)
      : null
    const removedIds = getRemovedWorktreeIdsAfterAuthoritativeScan(
      state,
      args.repoId,
      args.refresh.result,
      args.hostId
    ).filter((id) => !migratablePriorIds?.has(id))
    precomputedRemoved = { state, ids: removedIds }
    flushPurgedWorkspaceEdits(
      state,
      removedIds.map((id) => hostWorktreeTarget({ id, hostId: args.hostId }))
    )
    if (removedIds.length > 0) {
      retireNotices = captureWorkspaceTerminalNoticeRemoval(state, removedIds)
    }
  }
  const decision: { outcome: WorktreeListingMergeOutcome } = { outcome: 'not-current' }
  let authoritativelyRemovedIds: readonly string[] = []
  let authoritativelySeenIds: readonly string[] = []
  let migratedPriorPairs: readonly [string, string][] = []
  get().updateAgentStatusState((s, changedPaneKeys) => {
    const refusal = worktreeListingRefusal(
      s,
      args.refresh,
      args.repoId,
      args.hostId,
      args.ownerWasMissingAtStart &&
        (!args.refresh.directSshAuthority || s.repos === args.missingDirectSshOwnerReposSnapshot)
    )
    if (refusal) {
      decision.outcome = refusal
      return s
    }
    decision.outcome = 'applied'
    const matchOptions = worktreeHostMatchOptions(s, args.repoId, args.hostId)
    const matchesRefreshHost = (worktree: Worktree): boolean =>
      worktreeMatchesHost(worktree, args.hostId, matchOptions)
    const currentWorktrees = s.worktreesByRepo[args.repoId]
    const preservedWorktrees = preserveConcurrentDisplayName(
      preserveConcurrentManualOrder(
        args.refresh.result.worktrees,
        args.requestStartedWorktrees,
        currentWorktrees,
        matchesRefreshHost
      ),
      args.requestStartedWorktrees,
      currentWorktrees,
      matchesRefreshHost
    )
    const refreshResult =
      preservedWorktrees === args.refresh.result.worktrees
        ? args.refresh.result
        : { ...args.refresh.result, worktrees: preservedWorktrees }
    const useCachedIdentity = usesCachedWorktreeIdentity(refreshResult, args.hostId)
    const incoming = routeListingBranchSwitchesThroughGitIdentity({
      requestStarted: args.requestStartedWorktrees,
      current: currentWorktrees,
      incoming: toVisibleWorktrees(refreshResult, args.hostId, args.setup),
      refreshHostId: args.hostId,
      useCachedIdentity,
      matchesRefreshHost,
      hasBranchScopedReviewContext: hasBranchScopedHostedReviewContext,
      updateWorktreeGitIdentity: s.updateWorktreeGitIdentity
    })
    const worktrees = preserveLocalSharedUnread(
      args.hostId,
      sanitizeHostedReviewLinksForBranchClears(incoming, currentWorktrees),
      currentWorktrees,
      matchesRefreshHost
    )
    const currentDetected = s.detectedWorktreesByRepo[args.repoId]
    const mergedDetected = mergeDetectedWorktreesForHost(
      currentDetected,
      refreshResult,
      args.hostId,
      args,
      matchOptions
    )
    const detectedChanged = !areDetectedWorktreeResultsEqual(currentDetected, mergedDetected)
    const detectedPatch = detectedChanged
      ? { detectedWorktreesByRepo: { ...s.detectedWorktreesByRepo, [args.repoId]: mergedDetected } }
      : null
    const authorityPatch = appliedWorktreeCatalogAuthorityPatch(s, args.repoId, args.refresh)
    const versionPatch = appliedWorktreeCatalogVersionPatch(
      s,
      args.repoId,
      args.hostId,
      refreshResult.catalogVersion
    )
    const versionChanged = versionPatch.worktreeCatalogVersionByRepoHost !== undefined
    const keepCurrent = worktrees.length === 0 || useCachedIdentity
    if (!refreshResult.authoritative && keepCurrent && currentWorktrees?.some(matchesRefreshHost)) {
      return authorityPatch || detectedPatch || versionChanged
        ? { ...versionPatch, ...authorityPatch, ...detectedPatch }
        : s
    }
    const mergedWorktrees = mergeWorktreesForHost(
      currentWorktrees,
      worktrees,
      args.hostId,
      matchOptions
    )
    const prior =
      refreshResult.authoritative && refreshResult.source === 'git'
        ? reconcilePriorWorktreeIdentities(s, refreshResult.worktrees, args.hostId)
        : null
    const priorIdentityPatch = prior?.statePatch ?? {}
    const migratedOldIds = prior?.migratedOldIds
    migratedPriorPairs = prior?.migratedPairs ?? []
    const hasPriorIdentityPatch = Object.keys(priorIdentityPatch).length > 0
    const removedIds =
      args.purgeRemovedWorktrees === false
        ? []
        : (precomputedRemoved?.state === s
            ? precomputedRemoved.ids
            : getRemovedWorktreeIdsAfterAuthoritativeScan(
                s,
                args.repoId,
                args.refresh.result,
                args.hostId
              )
          ).filter((id) => !migratedOldIds?.has(id))
    authoritativelyRemovedIds = removedIds
    if (args.refresh.result.authoritative) {
      authoritativelySeenIds = args.refresh.result.worktrees.map((worktree) => worktree.id)
    }
    const worktreesChanged = !catalogRowsEqual(currentWorktrees, mergedWorktrees)
    if (
      !worktreesChanged &&
      !detectedChanged &&
      !hasPriorIdentityPatch &&
      removedIds.length === 0 &&
      !versionChanged &&
      !authorityPatch
    ) {
      return s
    }
    const stateForPurge = hasPriorIdentityPatch ? { ...s, ...priorIdentityPatch } : s
    return {
      ...priorIdentityPatch,
      ...versionPatch,
      ...authorityPatch,
      ...(worktreesChanged
        ? {
            worktreesByRepo: replaceRecordEntries(s.worktreesByRepo, [
              [args.repoId, mergedWorktrees]
            ]),
            // Why: an order save re-reads as a sortOrder-only change; re-sorting on it would schedule the next save (#27268).
            ...(worktreesDifferOnlyInSortOrder(currentWorktrees, mergedWorktrees)
              ? { sortOrderEpoch: s.sortOrderEpoch + 1 }
              : { sortEpoch: s.sortEpoch + 1 })
          }
        : {}),
      ...detectedPatch,
      ...(removedIds.length > 0
        ? buildWorktreePurgeState(
            stateForPurge,
            removedIds.map((id) => hostWorktreeTarget({ id, hostId: args.hostId })),
            changedPaneKeys
          )
        : {})
    }
  })
  if (decision.outcome === 'applied') {
    // Why outside the updater: keep module-level view/dismissal caches consistent with the committed apply.
    for (const [oldId, newId] of migratedPriorPairs) {
      migrateHugeRepoWarningDismissal(oldId, newId)
      renameCombinedDiffViewOwner(oldId, newId)
      migrateHostedReviewLinkMutationGeneration(oldId, newId)
    }
    retireNotices?.(get())
    // Why: applied outside the updater so a repeated updater call cannot double-apply the removal memory.
    forgetAuthoritativelyRemovedWorktrees(args.hostId, authoritativelySeenIds)
    rememberAuthoritativelyRemovedWorktrees(args.hostId, authoritativelyRemovedIds)
    // Retire metadata only on real scans; legacy session-fallback claims authority but truncates/filter rows, so omissions prove no deletion.
    forgetPersistedWorktreeMetaForRemovals(
      args.repoId,
      args.hostId,
      args.refresh.result.source === 'git' ? authoritativelyRemovedIds : []
    )
  }
  return decision.outcome
}
