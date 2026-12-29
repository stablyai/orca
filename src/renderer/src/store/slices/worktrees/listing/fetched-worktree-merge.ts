import { captureWorkspaceTerminalNoticeRemoval } from '../../../terminals/retirement/terminal-notice-removal'
import { noteAppliedWorktreeScan } from './worktree-refresh-result'
import { appliedWorktreeCatalogVersionPatch } from './worktree-catalog-version-state'
import {
  appliedWorktreeCatalogAuthorityPatch,
  usesCachedWorktreeIdentity
} from './worktree-catalog-absence'
import type { AppState, AppStoreSet } from '../../../types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { routeListingBranchSwitchesThroughGitIdentity } from './worktree-listing-branch-switch'
import {
  areDetectedWorktreeResultsEqual,
  worktreesDifferOnlyInSortOrder
} from './worktree-catalog-visibility'
import { catalogRowsEqual } from '../../../../lib/catalog-reconciliation/catalog-row-reconciliation'
import { mergeDetectedWorktreesForHost } from './detected-worktree-host-merge'
import { leaveKeptActiveWorktree } from './kept-worktree-ids-by-host'
import {
  mergeWorktreesForHost,
  toVisibleWorktrees,
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from './worktree-host-ownership'
import { getRemovedWorktreeIdsAfterAuthoritativeScan } from './worktree-purge-ids'
import {
  hasBranchScopedHostedReviewContext,
  sanitizeHostedReviewLinksForBranchClears
} from '../metadata/hosted-review-link-mutation'
import {
  worktreeListingRefusal,
  type WorktreeListingMergeOutcome
} from './detected-worktree-refresh-admission'
import {
  settleDroppedBeforeListing,
  strandMissingWorkspaceTexts
} from '../teardown/missing-workspace-unsaved-texts'
import { withoutTextsOfRemovedWorkspaces } from '@/lib/workspace/persistence/stranded-editor-drafts'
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

export function mergeFetchedWorktrees(
  set: AppStoreSet,
  get: () => AppState,
  args: FencedWorktreeMergeArgs
): WorktreeListingMergeOutcome {
  let retireNotices: ((after: AppState) => void) | undefined
  let precomputedRemoved: { state: AppState; ids: string[] } | undefined
  if (args.purgeRemovedWorktrees !== false) {
    // Why before the updater: delayed views must commit text the purge may offer back.
    const state = get()
    const removedIds = getRemovedWorktreeIdsAfterAuthoritativeScan(
      state,
      args.repoId,
      args.refresh.result,
      args.hostId
    )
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
      // An unverified row's branch may predate the links it was joined with, so it proves no switch.
      matchesRefreshHost: (worktree) => !worktree.unverified && matchesRefreshHost(worktree),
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
    const removedIds =
      args.purgeRemovedWorktrees === false
        ? []
        : precomputedRemoved?.state === s
          ? precomputedRemoved.ids
          : getRemovedWorktreeIdsAfterAuthoritativeScan(
              s,
              args.repoId,
              args.refresh.result,
              args.hostId
            )
    authoritativelyRemovedIds = removedIds
    if (args.refresh.result.authoritative) {
      authoritativelySeenIds = args.refresh.result.worktrees.map((worktree) => worktree.id)
    }
    const worktreesChanged = !catalogRowsEqual(currentWorktrees, mergedWorktrees)
    if (
      !worktreesChanged &&
      !detectedChanged &&
      removedIds.length === 0 &&
      !versionChanged &&
      !authorityPatch
    ) {
      return s
    }
    return {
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
        ? {
            ...buildWorktreePurgeState(
              s,
              removedIds.map((id) => hostWorktreeTarget({ id, hostId: args.hostId })),
              changedPaneKeys
            ),
            ...strandMissingWorkspaceTexts(
              s,
              removedIds.filter((id) => !args.refresh.result.removedInOrca?.includes(id))
            )
          }
        : {})
    }
  })
  if (decision.outcome === 'applied') {
    noteAppliedWorktreeScan(args.repoId, args.refresh)
    if (!get().hasAppliedWorktreeListing) {
      // Why: the sidebar's empty state needs a real listing, not the placeholders session hydration seeds.
      set({ hasAppliedWorktreeListing: true })
    }
    retireNotices?.(get())
    leaveKeptActiveWorktree(set, get(), args.hostId, args.refresh.result)
    const { removedInOrca } = args.refresh.result
    if (removedInOrca) {
      // Another window or client may have removed a workspace that was already missing here.
      set((s) => ({
        strandedEditorDrafts: withoutTextsOfRemovedWorkspaces(s.strandedEditorDrafts, (key) =>
          removedInOrca.includes(key)
        )
      }))
    }
    if (args.refresh.result.authoritative && settleDroppedBeforeListing(args.repoId)) {
      // An unchanged list changes nothing else that would retry the texts.
      set((s) => ({ strandedEditorDrafts: { ...s.strandedEditorDrafts } }))
    }
    // Why: applied outside the updater so a repeated updater call cannot double-apply the removal memory.
    forgetAuthoritativelyRemovedWorktrees(args.hostId, authoritativelySeenIds)
    rememberAuthoritativelyRemovedWorktrees(args.hostId, authoritativelyRemovedIds)
    // Retire metadata only on real scans; legacy session-fallback claims authority but truncates/filter rows, so omissions prove no deletion.
    forgetPersistedWorktreeMetaForRemovals(
      args.repoId,
      args.hostId,
      args.refresh.result.source === 'git' ? authoritativelyRemovedIds : [],
      args.refresh.result.remoteLayoutScanRevision
    )
  }
  return decision.outcome
}
