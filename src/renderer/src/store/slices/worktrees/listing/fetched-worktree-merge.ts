import { captureWorkspaceTerminalNoticeRemoval } from '../../../terminals/retirement/terminal-notice-removal'
import type { StateCreator } from 'zustand'
import { appliedWorktreeCatalogVersionPatch } from './worktree-catalog-version-state'
import { appliedWorktreeCatalogAuthorityPatch } from './worktree-catalog-absence'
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
import { migrateCaseOnlyMainWorktreeIdentityBeforePurge } from './case-only-main-worktree-identity-migration'
import {
  getRemovedWorktreeIdsAfterAuthoritativeScan,
  mergeWorktreesForHost,
  toVisibleWorktrees,
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from './worktree-host-ownership'
import {
  hasBranchScopedHostedReviewContext,
  sanitizeHostedReviewLinksForBranchClears
} from '../metadata/hosted-review-link-mutation'
import {
  worktreeListingRefusal,
  type WorktreeListingMergeOutcome
} from './detected-worktree-refresh-admission'
import { buildWorktreePurgeState } from '../teardown/worktree-purge-state'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { flushPurgedWorkspaceEdits } from '../teardown/removed-workspace-unsaved-files'
import { hostWorktreeTarget } from '../../../../../../shared/worktree/host-qualified-identity'
import { isDisplayNamePersistencePending } from '../metadata/worktree-meta-persist'
import { branchName } from '@/lib/source-control/branches/branch-name'
import {
  forgetAuthoritativelyRemovedWorktrees,
  forgetPersistedWorktreeMetaForRemovals,
  rememberAuthoritativelyRemovedWorktrees
} from './authoritative-worktree-removal-memory'
import type { FencedWorktreeMergeArgs } from './worktree-slice-types'

function indexHostWorktreesById(
  worktrees: readonly Worktree[],
  matchesRefreshHost: (worktree: Worktree) => boolean
): Map<string, Worktree> {
  const byId = new Map<string, Worktree>()
  for (const worktree of worktrees) {
    if (matchesRefreshHost(worktree)) {
      byId.set(worktree.id, worktree)
    }
  }
  return byId
}

export function preserveConcurrentManualOrder<T extends Worktree>(
  incoming: readonly T[],
  requestStarted: readonly Worktree[] | undefined,
  current: readonly Worktree[] | undefined,
  matchesRefreshHost: (worktree: Worktree) => boolean
): T[] {
  if (!requestStarted || !current || requestStarted === current) {
    return [...incoming]
  }
  const startedById = indexHostWorktreesById(requestStarted, matchesRefreshHost)
  const currentById = indexHostWorktreesById(current, matchesRefreshHost)
  return incoming.map((worktree) => {
    const started = startedById.get(worktree.id)
    const latest = currentById.get(worktree.id)
    if (!started || !latest || started.manualOrder === latest.manualOrder) {
      return worktree
    }
    // Why: a refresh response may predate a completed drag; the renderer's optimistic rank is newer.
    return { ...worktree, manualOrder: latest.manualOrder }
  })
}

export function preserveConcurrentDisplayName<T extends Worktree>(
  incoming: readonly T[],
  requestStarted: readonly Worktree[] | undefined,
  current: readonly Worktree[] | undefined,
  matchesRefreshHost: (worktree: Worktree) => boolean
): T[] {
  if (!requestStarted || !current) {
    return [...incoming]
  }
  const startedById = indexHostWorktreesById(requestStarted, matchesRefreshHost)
  const currentById =
    requestStarted === current ? startedById : indexHostWorktreesById(current, matchesRefreshHost)
  return incoming.map((worktree) => {
    const started = startedById.get(worktree.id)
    const latest = currentById.get(worktree.id)
    if (!started || !latest) {
      return worktree
    }
    if (isDisplayNamePersistencePending(worktree.id, latest.hostId)) {
      return {
        ...worktree,
        displayName: latest.displayName,
        ...(latest.displayNameMode !== undefined
          ? { displayNameMode: latest.displayNameMode }
          : { displayNameMode: undefined })
      }
    }
    const latestChanged =
      latest.displayName !== started.displayName ||
      latest.displayNameMode !== started.displayNameMode
    // The label is the stable stale-response marker; mode may be absent on an
    // older host or newly projected by a newer one.
    const incomingIsStale = worktree.displayName === started.displayName
    const latestDisplayNameIsPinned =
      latest.displayNameMode === 'fixed' ||
      (latest.displayNameMode === undefined && latest.cliProvenance?.kind === 'created-by-cli')
    const incomingBranchShort = branchName(worktree.branch)
    // Old hosts re-derive automatic labels from branch (or path basename when detached);
    // any other label in their response is explicit meta a peer wrote there.
    const incomingLooksAutomatic =
      worktree.displayName === incomingBranchShort ||
      (incomingBranchShort === '' &&
        worktree.displayName === (worktree.path.split(/[\\/]/).pop() ?? ''))
    if (
      worktree.displayNameMode === undefined &&
      latestDisplayNameIsPinned &&
      incomingLooksAutomatic
    ) {
      // Older hosts omit provenance; never let their re-derived label replace a pinned one.
      return {
        ...worktree,
        displayName: latest.displayName,
        ...(latest.displayNameMode !== undefined
          ? { displayNameMode: latest.displayNameMode }
          : { displayNameMode: undefined })
      }
    }
    if (!latestChanged || !incomingIsStale) {
      return worktree
    }
    return {
      ...worktree,
      displayName: latest.displayName,
      ...(latest.displayNameMode !== undefined
        ? { displayNameMode: latest.displayNameMode }
        : { displayNameMode: undefined })
    }
  })
}

export function mergeFetchedWorktrees(
  _set: Parameters<StateCreator<AppState, [], [], WorktreeSlice>>[0],
  get: () => AppState,
  args: FencedWorktreeMergeArgs
): WorktreeListingMergeOutcome {
  let retireNotices: ((after: AppState) => void) | undefined
  migrateCaseOnlyMainWorktreeIdentityBeforePurge(get(), args)
  if (args.purgeRemovedWorktrees !== false) {
    // Why before the updater: delayed views must commit text the purge may offer back.
    const state = get()
    const removedIds = getRemovedWorktreeIdsAfterAuthoritativeScan(
      state,
      args.repoId,
      args.refresh.result,
      args.hostId
    )
    flushPurgedWorkspaceEdits(
      state,
      removedIds.map((id) => hostWorktreeTarget({ id, hostId: args.hostId }))
    )
    if (removedIds.length > 0) {
      retireNotices = captureWorkspaceTerminalNoticeRemoval(state, removedIds)
    }
  }
  // Why a holder: the updater decides the outcome, and a narrowed `let` would hide that assignment.
  const decision: { outcome: WorktreeListingMergeOutcome } = { outcome: 'not-current' }
  let authoritativelyRemovedIds: readonly string[] = []
  let authoritativelySeenIds: readonly string[] = []
  get().updateAgentStatusState((s, changedPaneKeys) => {
    // Check live applied catalog before any row/detection/purge merge so in-flight listings cannot undo newer create/remove replies.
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
    const currentWorktrees = s.worktreesByRepo[args.repoId]
    const refreshResult = {
      ...args.refresh.result,
      worktrees: preserveConcurrentDisplayName(
        preserveConcurrentManualOrder(
          args.refresh.result.worktrees,
          args.requestStartedWorktrees,
          currentWorktrees,
          (worktree) => worktreeMatchesHost(worktree, args.hostId, matchOptions)
        ),
        args.requestStartedWorktrees,
        currentWorktrees,
        (worktree) => worktreeMatchesHost(worktree, args.hostId, matchOptions)
      )
    }
    let incoming = toVisibleWorktrees(refreshResult, args.hostId, args.setup)
    incoming = routeListingBranchSwitchesThroughGitIdentity({
      requestStarted: args.requestStartedWorktrees,
      current: s.worktreesByRepo[args.repoId],
      incoming,
      refreshHostId: args.hostId,
      matchesRefreshHost: (worktree) => worktreeMatchesHost(worktree, args.hostId, matchOptions),
      hasBranchScopedReviewContext: hasBranchScopedHostedReviewContext,
      updateWorktreeGitIdentity: s.updateWorktreeGitIdentity
    })
    const worktrees = sanitizeHostedReviewLinksForBranchClears(
      incoming,
      s.worktreesByRepo[args.repoId]
    )
    const currentForHost = (s.worktreesByRepo[args.repoId] ?? []).filter((worktree) =>
      worktreeMatchesHost(worktree, args.hostId, matchOptions)
    )
    const mergedDetected = mergeDetectedWorktreesForHost(
      s.detectedWorktreesByRepo[args.repoId],
      refreshResult,
      args.hostId,
      args,
      matchOptions
    )
    const detectedChanged = !areDetectedWorktreeResultsEqual(
      s.detectedWorktreesByRepo[args.repoId],
      mergedDetected
    )
    const detectedPatch = detectedChanged
      ? { detectedWorktreesByRepo: { ...s.detectedWorktreesByRepo, [args.repoId]: mergedDetected } }
      : null
    const authorityPatch = appliedWorktreeCatalogAuthorityPatch(s, args.repoId, args.refresh)
    // Stored rows from a stopped WSL distro lack branch state the scanned rows already have.
    const keepCurrent = worktrees.length === 0 || !!args.refresh.result.wslDistroStopped
    if (!args.refresh.result.authoritative && keepCurrent && currentForHost.length > 0) {
      return authorityPatch || detectedPatch ? { ...authorityPatch, ...detectedPatch } : s
    }
    const mergedWorktrees = mergeWorktreesForHost(
      s.worktreesByRepo[args.repoId],
      worktrees,
      args.hostId,
      matchOptions
    )
    const removedIds =
      args.purgeRemovedWorktrees === false
        ? []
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
    const worktreesChanged = !catalogRowsEqual(s.worktreesByRepo[args.repoId], mergedWorktrees)
    const versionPatch = appliedWorktreeCatalogVersionPatch(
      s,
      args.repoId,
      args.hostId,
      args.refresh.result.catalogVersion
    )
    if (
      !worktreesChanged &&
      !detectedChanged &&
      removedIds.length === 0 &&
      Object.keys(versionPatch).length === 0 &&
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
            ...(worktreesDifferOnlyInSortOrder(s.worktreesByRepo[args.repoId], mergedWorktrees)
              ? { sortOrderEpoch: s.sortOrderEpoch + 1 }
              : { sortEpoch: s.sortEpoch + 1 })
          }
        : {}),
      ...detectedPatch,
      ...(removedIds.length > 0
        ? buildWorktreePurgeState(
            s,
            removedIds.map((id) => hostWorktreeTarget({ id, hostId: args.hostId })),
            changedPaneKeys
          )
        : {})
    }
  })
  if (decision.outcome === 'applied') {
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
