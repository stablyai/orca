import {
  omitWorktreeRecordKey as omitKey,
  setBoundedWorktreeRecordEntry
} from '../bounded-worktree-record'
import type { EditorSlice } from '../types/editor-slice'
import {
  areGitStatusEntriesEqual,
  areTrackedConflictMapsEqual,
  reconcileOpenFilesForStatus
} from './git-status-reconciliation'
import {
  branchCompareMatchesStatusHead,
  createLoadingBranchCompareSummary,
  getKnownGitHead
} from './branch-compare-state'
import { closeDroppedEditorFileTabsThroughLayoutOwner } from '../tabs/editor-tab-close-through-layout-owner'
import { nextOperationMarkerMaps } from './git-status-operation-markers'
import { notifyUnchangedGitStatus } from './unchanged-git-status-listeners'
import { DEFAULT_GIT_STATUS_LIMIT } from '../../../../../../shared/git/status/git-status-limit'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createGitStatusActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  EditorSlice,
  | 'gitStatusByWorktree'
  | 'gitStatusHostByWorktree'
  | 'gitStatusHeadByWorktree'
  | 'gitStatusIgnoreCaseByWorktree'
  | 'gitRebaseIndexObservationByWorktree'
  | 'gitOperationRunIdentityByWorktree'
  | 'gitPreparedCommitMessageByWorktree'
  | 'gitStatusHugeByWorktree'
  | 'gitStatusReadErrorByWorktree'
  | 'gitBranchLineTotalByWorktree'
  | 'gitIgnoredPathsByWorktree'
  | 'gitConflictOperationByWorktree'
  | 'trackedConflictPathsByWorktree'
  | 'trackConflictPath'
  | 'setGitStatus'
  | 'setConflictOperation'
> {
  return {
    gitStatusByWorktree: {},
    gitStatusHostByWorktree: {},
    gitStatusHeadByWorktree: {},
    gitStatusIgnoreCaseByWorktree: {},
    gitRebaseIndexObservationByWorktree: {},
    gitOperationRunIdentityByWorktree: {},
    gitPreparedCommitMessageByWorktree: {},
    gitStatusHugeByWorktree: {},
    gitStatusReadErrorByWorktree: {},
    gitBranchLineTotalByWorktree: {},
    gitIgnoredPathsByWorktree: {},
    gitConflictOperationByWorktree: {},
    trackedConflictPathsByWorktree: {},
    trackConflictPath: (worktreeId, path, conflictKind) =>
      set((s) => {
        const nextTracked = {
          ...s.trackedConflictPathsByWorktree[worktreeId],
          [path]: conflictKind
        }
        return {
          trackedConflictPathsByWorktree: {
            ...s.trackedConflictPathsByWorktree,
            [worktreeId]: nextTracked
          }
        }
      }),
    // Why: session-local conflict tracking (Resolved-locally) lives only in the renderer; main returns raw git status, so the renderer owns conflictStatusSource.
    setGitStatus: (worktreeId, status, ownerHostId = null) => {
      const { readError } = status
      if (readError !== undefined) {
        // A failed read proves nothing about the tree, so keep the last known state and flag it.
        set((s) =>
          s.gitStatusReadErrorByWorktree[worktreeId] === readError
            ? s
            : {
                gitStatusReadErrorByWorktree: {
                  ...s.gitStatusReadErrorByWorktree,
                  [worktreeId]: readError
                }
              }
        )
        // Conflict markers are read independently of the index, so the banner stays live.
        get().setConflictOperation(worktreeId, status.conflictOperation)
        return
      }
      const filesBefore = get().openFiles
      const entriesBefore = get().gitStatusByWorktree[worktreeId]
      set((s) => {
        const hadStatusEntry = Object.hasOwn(s.gitStatusByWorktree, worktreeId)
        const prevEntries = s.gitStatusByWorktree[worktreeId] ?? []
        const prevOperation = s.gitConflictOperationByWorktree[worktreeId] ?? 'unknown'
        const currentTracked = { ...s.trackedConflictPathsByWorktree[worktreeId] }
        // Why: main process doesn't set conflictStatusSource; stamp 'git' here for live u-records ('session' is stamped below for Resolved-locally).
        const normalizedEntries = status.entries.map((entry) =>
          entry.conflictStatus === 'unresolved'
            ? { ...entry, conflictStatusSource: 'git' as const }
            : entry
        )
        const unresolvedEntries = normalizedEntries.filter(
          (entry) => entry.conflictStatus === 'unresolved' && entry.conflictKind
        )
        const unresolvedByPath = new Map(unresolvedEntries.map((entry) => [entry.path, entry]))
        const statusIsComplete = status.didHitLimit !== true
        // Why: a capped snapshot cannot prove that an omitted conflict operation ended.
        const nextOperation =
          !statusIsComplete && status.conflictOperation === 'unknown'
            ? prevOperation
            : status.conflictOperation

        // Unknown operation with zero conflicts can mean abort; clear tracking instead of calling every path Resolved locally.
        if (
          statusIsComplete &&
          nextOperation === 'unknown' &&
          prevOperation !== 'unknown' &&
          unresolvedByPath.size === 0
        ) {
          for (const path of Object.keys(currentTracked)) {
            delete currentTracked[path]
          }
        }

        const nextEntries = normalizedEntries.map((entry) => {
          if (entry.conflictStatus === 'unresolved') {
            return entry
          }
          const trackedConflictKind = currentTracked[entry.path]
          if (!trackedConflictKind) {
            return entry
          }
          return {
            ...entry,
            conflictKind: trackedConflictKind,
            conflictStatus: 'resolved_locally' as const,
            conflictStatusSource: 'session' as const
          }
        })

        if (statusIsComplete) {
          const visiblePaths = new Set(nextEntries.map((entry) => entry.path))
          for (const path of Object.keys(currentTracked)) {
            if (!visiblePaths.has(path) && !unresolvedByPath.has(path)) {
              delete currentTracked[path]
            }
          }
        }

        const nextOpenFiles = reconcileOpenFilesForStatus(
          s.openFiles,
          worktreeId,
          nextEntries,
          statusIsComplete
        )
        const ownerUnchanged = s.gitStatusHostByWorktree[worktreeId] === ownerHostId
        const statusUnchanged = hadStatusEntry && areGitStatusEntriesEqual(prevEntries, nextEntries)
        const trackedUnchanged = areTrackedConflictMapsEqual(
          s.trackedConflictPathsByWorktree[worktreeId] ?? {},
          currentTracked
        )
        const openFilesUnchanged = nextOpenFiles === s.openFiles
        const operationUnchanged = prevOperation === nextOperation

        const prevIgnored = s.gitIgnoredPathsByWorktree[worktreeId]
        const nextIgnored = status.ignoredPaths ?? []
        const ignoredUnchanged =
          prevIgnored !== undefined &&
          prevIgnored.length === nextIgnored.length &&
          prevIgnored.every((p, i) => p === nextIgnored[i])

        const prevHuge = s.gitStatusHugeByWorktree[worktreeId]
        // Staged and conflicted rows past the cap are listed too; the banner names the cap itself.
        const nextHuge = status.didHitLimit
          ? { limit: Math.min(nextEntries.length, DEFAULT_GIT_STATUS_LIMIT) }
          : undefined
        const hugeUnchanged = (prevHuge?.limit ?? null) === (nextHuge?.limit ?? null)

        const prevBranchLineTotal = s.gitBranchLineTotalByWorktree[worktreeId] ?? null
        // Omission preserves deferred totals; explicit unavailability clears only its own fork point.
        const totalUnavailable =
          status.branchLineTotalUnavailable !== undefined &&
          status.branchLineTotalUnavailable === prevBranchLineTotal?.mergeBase
        const nextBranchLineTotal =
          status.didHitLimit || totalUnavailable
            ? null
            : (status.branchLineTotal ?? prevBranchLineTotal)
        const branchLineTotalUnchanged =
          prevBranchLineTotal === nextBranchLineTotal ||
          (prevBranchLineTotal !== null &&
            nextBranchLineTotal !== null &&
            prevBranchLineTotal.added === nextBranchLineTotal.added &&
            prevBranchLineTotal.removed === nextBranchLineTotal.removed &&
            prevBranchLineTotal.mergeBase === nextBranchLineTotal.mergeBase &&
            (prevBranchLineTotal.test?.added ?? null) ===
              (nextBranchLineTotal.test?.added ?? null) &&
            (prevBranchLineTotal.test?.removed ?? null) ===
              (nextBranchLineTotal.test?.removed ?? null) &&
            (prevBranchLineTotal.generated?.added ?? null) ===
              (nextBranchLineTotal.generated?.added ?? null) &&
            (prevBranchLineTotal.generated?.removed ?? null) ===
              (nextBranchLineTotal.generated?.removed ?? null))

        const readErrorUnchanged = !Object.hasOwn(s.gitStatusReadErrorByWorktree, worktreeId)

        const prevStatusHead = s.gitStatusHeadByWorktree[worktreeId]
        const nextStatusHead = getKnownGitHead(status.head)
        const statusHeadUnchanged = prevStatusHead === nextStatusHead
        const nextMarkerMaps = nextOperationMarkerMaps(s, worktreeId, status)

        const prevBranchSummary = s.gitBranchCompareSummaryByWorktree[worktreeId]
        // Why: a compare request can finish after git status observed a new HEAD; reject the stale snapshot before it renders a false clean state.
        const shouldInvalidateBranchCompare =
          !statusHeadUnchanged &&
          nextStatusHead !== undefined &&
          prevBranchSummary?.status === 'ready' &&
          !branchCompareMatchesStatusHead(prevBranchSummary, nextStatusHead)

        if (
          statusUnchanged &&
          ownerUnchanged &&
          trackedUnchanged &&
          openFilesUnchanged &&
          operationUnchanged &&
          ignoredUnchanged &&
          hugeUnchanged &&
          branchLineTotalUnchanged &&
          readErrorUnchanged &&
          statusHeadUnchanged &&
          nextMarkerMaps === null &&
          !shouldInvalidateBranchCompare
        ) {
          return s
        }

        const nextBranchLineTotalMap = branchLineTotalUnchanged
          ? s.gitBranchLineTotalByWorktree
          : nextBranchLineTotal
            ? { ...s.gitBranchLineTotalByWorktree, [worktreeId]: nextBranchLineTotal }
            : omitKey(s.gitBranchLineTotalByWorktree, worktreeId)

        const nextHugeMap = hugeUnchanged
          ? s.gitStatusHugeByWorktree
          : nextHuge
            ? { ...s.gitStatusHugeByWorktree, [worktreeId]: nextHuge }
            : omitKey(s.gitStatusHugeByWorktree, worktreeId)

        const nextStatusHeadMap = statusHeadUnchanged
          ? s.gitStatusHeadByWorktree
          : nextStatusHead
            ? { ...s.gitStatusHeadByWorktree, [worktreeId]: nextStatusHead }
            : omitKey(s.gitStatusHeadByWorktree, worktreeId)
        const nextBranchCompareSummaries = shouldInvalidateBranchCompare
          ? {
              ...s.gitBranchCompareSummaryByWorktree,
              [worktreeId]: createLoadingBranchCompareSummary(prevBranchSummary.baseRef)
            }
          : s.gitBranchCompareSummaryByWorktree
        const nextBranchChanges = shouldInvalidateBranchCompare
          ? { ...s.gitBranchChangesByWorktree, [worktreeId]: [] }
          : s.gitBranchChangesByWorktree

        const nextReadErrorMap = readErrorUnchanged
          ? s.gitStatusReadErrorByWorktree
          : omitKey(s.gitStatusReadErrorByWorktree, worktreeId)

        return {
          openFiles: nextOpenFiles,
          gitStatusHugeByWorktree: nextHugeMap,
          gitStatusReadErrorByWorktree: nextReadErrorMap,
          gitBranchLineTotalByWorktree: nextBranchLineTotalMap,
          gitStatusHeadByWorktree: nextStatusHeadMap,
          ...nextMarkerMaps,
          gitStatusHostByWorktree: ownerUnchanged
            ? s.gitStatusHostByWorktree
            : { ...s.gitStatusHostByWorktree, [worktreeId]: ownerHostId },
          gitStatusByWorktree: statusUnchanged
            ? s.gitStatusByWorktree
            : { ...s.gitStatusByWorktree, [worktreeId]: nextEntries },
          gitIgnoredPathsByWorktree: ignoredUnchanged
            ? s.gitIgnoredPathsByWorktree
            : setBoundedWorktreeRecordEntry(
                s.gitIgnoredPathsByWorktree,
                worktreeId,
                nextIgnored,
                32,
                s.activeWorktreeId
              ),
          gitConflictOperationByWorktree: operationUnchanged
            ? s.gitConflictOperationByWorktree
            : { ...s.gitConflictOperationByWorktree, [worktreeId]: nextOperation },
          trackedConflictPathsByWorktree: trackedUnchanged
            ? s.trackedConflictPathsByWorktree
            : Object.keys(currentTracked).length === 0
              ? omitKey(s.trackedConflictPathsByWorktree, worktreeId)
              : { ...s.trackedConflictPathsByWorktree, [worktreeId]: currentTracked },
          gitBranchCompareSummaryByWorktree: nextBranchCompareSummaries,
          gitBranchChangesByWorktree: nextBranchChanges
        }
      })
      // A resolved deleted-side conflict drops its placeholder record; main closes its tab, and its frame drops it.
      if (filesBefore && filesBefore !== get().openFiles) {
        closeDroppedEditorFileTabsThroughLayoutOwner(get(), filesBefore, worktreeId)
      }
      if (get().gitStatusByWorktree[worktreeId] === entriesBefore) {
        notifyUnchangedGitStatus(worktreeId)
      }
    },
    setConflictOperation: (worktreeId, operation) =>
      set((s) => {
        const prev = s.gitConflictOperationByWorktree[worktreeId] ?? 'unknown'
        if (prev === operation) {
          return s
        }
        // Why: when the operation clears on a non-active worktree, omit the cleared map so empty entries do not linger.
        const shouldClearTracked =
          operation === 'unknown' &&
          prev !== 'unknown' &&
          Object.hasOwn(s.trackedConflictPathsByWorktree, worktreeId)
        return {
          gitConflictOperationByWorktree: {
            ...s.gitConflictOperationByWorktree,
            [worktreeId]: operation
          },
          ...(shouldClearTracked
            ? {
                trackedConflictPathsByWorktree: omitKey(
                  s.trackedConflictPathsByWorktree,
                  worktreeId
                )
              }
            : {})
        }
      })
  }
}
