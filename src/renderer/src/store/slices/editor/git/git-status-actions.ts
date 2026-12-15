import {
  omitWorktreeRecordKey as omitKey,
  setBoundedWorktreeRecordEntry
} from '../bounded-worktree-record'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import {
  areBranchLineTotalsEqual,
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
import { DEFAULT_GIT_STATUS_LIMIT } from '../../../../../../shared/git/status/git-status-limit'

const GIT_STATUS_WORKTREE_CACHE_LIMIT = 32
const boundGitStatusRecord = <T>(
  record: Record<string, T>,
  worktreeId: string,
  value: T,
  activeWorktreeId: string | null | undefined
): Record<string, T> =>
  setBoundedWorktreeRecordEntry(
    record,
    worktreeId,
    value,
    GIT_STATUS_WORKTREE_CACHE_LIMIT,
    activeWorktreeId
  )

export function createGitStatusActions(
  set: EditorSet,
  get: EditorGet
): Pick<
  EditorSlice,
  | 'gitStatusByWorktree'
  | 'gitStatusHeadByWorktree'
  | 'gitRebaseIndexObservationByWorktree'
  | 'gitOperationRunIdentityByWorktree'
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
    gitStatusHeadByWorktree: {},
    gitRebaseIndexObservationByWorktree: {},
    gitOperationRunIdentityByWorktree: {},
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
          trackedConflictPathsByWorktree: boundGitStatusRecord(
            s.trackedConflictPathsByWorktree,
            worktreeId,
            nextTracked,
            s.activeWorktreeId
          )
        }
      }),
    // Why: session-local conflict tracking (Resolved-locally) lives only in the renderer; main returns raw git status, so the renderer owns conflictStatusSource.
    setGitStatus: (worktreeId, status) => {
      const { readError } = status
      if (readError !== undefined) {
        // A failed read proves nothing about the tree, so keep the last known state and flag it.
        set((s) =>
          s.gitStatusReadErrorByWorktree[worktreeId] === readError
            ? s
            : {
                gitStatusReadErrorByWorktree: boundGitStatusRecord(
                  s.gitStatusReadErrorByWorktree,
                  worktreeId,
                  readError,
                  s.activeWorktreeId
                )
              }
        )
        // Conflict markers are read independently of the index, so the banner stays live.
        get().setConflictOperation(worktreeId, status.conflictOperation)
        return
      }
      const filesBefore = get().openFiles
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
        const branchLineTotalUnchanged = areBranchLineTotalsEqual(
          prevBranchLineTotal,
          nextBranchLineTotal
        )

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

        const bound = <T>(record: Record<string, T>, value: T): Record<string, T> =>
          boundGitStatusRecord(record, worktreeId, value, s.activeWorktreeId)

        const nextBranchLineTotalMap = branchLineTotalUnchanged
          ? s.gitBranchLineTotalByWorktree
          : nextBranchLineTotal
            ? bound(s.gitBranchLineTotalByWorktree, nextBranchLineTotal)
            : omitKey(s.gitBranchLineTotalByWorktree, worktreeId)

        const nextHugeMap = hugeUnchanged
          ? s.gitStatusHugeByWorktree
          : nextHuge
            ? bound(s.gitStatusHugeByWorktree, nextHuge)
            : omitKey(s.gitStatusHugeByWorktree, worktreeId)

        const nextStatusHeadMap = statusHeadUnchanged
          ? s.gitStatusHeadByWorktree
          : nextStatusHead
            ? bound(s.gitStatusHeadByWorktree, nextStatusHead)
            : omitKey(s.gitStatusHeadByWorktree, worktreeId)
        const nextBranchCompareSummaries = shouldInvalidateBranchCompare
          ? bound(
              s.gitBranchCompareSummaryByWorktree,
              createLoadingBranchCompareSummary(prevBranchSummary.baseRef)
            )
          : s.gitBranchCompareSummaryByWorktree
        const nextBranchChanges = shouldInvalidateBranchCompare
          ? bound(s.gitBranchChangesByWorktree, [])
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
          gitStatusByWorktree: statusUnchanged
            ? s.gitStatusByWorktree
            : bound(s.gitStatusByWorktree, nextEntries),
          gitIgnoredPathsByWorktree: ignoredUnchanged
            ? s.gitIgnoredPathsByWorktree
            : bound(s.gitIgnoredPathsByWorktree, nextIgnored),
          gitConflictOperationByWorktree: operationUnchanged
            ? s.gitConflictOperationByWorktree
            : bound(s.gitConflictOperationByWorktree, nextOperation),
          trackedConflictPathsByWorktree: trackedUnchanged
            ? s.trackedConflictPathsByWorktree
            : bound(s.trackedConflictPathsByWorktree, currentTracked),
          gitBranchCompareSummaryByWorktree: nextBranchCompareSummaries,
          gitBranchChangesByWorktree: nextBranchChanges
        }
      })
      // A resolved deleted-side conflict drops its placeholder record; main closes its tab, and its frame drops it.
      if (filesBefore && filesBefore !== get().openFiles) {
        closeDroppedEditorFileTabsThroughLayoutOwner(get(), filesBefore, worktreeId)
      }
    },
    setConflictOperation: (worktreeId, operation) =>
      set((s) => {
        const prev = s.gitConflictOperationByWorktree[worktreeId] ?? 'unknown'
        if (prev === operation) {
          return s
        }
        // Why: when the operation clears on a non-active worktree, also clear tracked conflict paths — same as setGitStatus does for the active one.
        const nextTracked =
          operation === 'unknown' && prev !== 'unknown'
            ? {}
            : s.trackedConflictPathsByWorktree[worktreeId]
        const trackedUnchanged = nextTracked === s.trackedConflictPathsByWorktree[worktreeId]
        return {
          gitConflictOperationByWorktree: boundGitStatusRecord(
            s.gitConflictOperationByWorktree,
            worktreeId,
            operation,
            s.activeWorktreeId
          ),
          ...(trackedUnchanged
            ? {}
            : {
                trackedConflictPathsByWorktree: boundGitStatusRecord(
                  s.trackedConflictPathsByWorktree,
                  worktreeId,
                  nextTracked,
                  s.activeWorktreeId
                )
              })
        }
      })
  }
}
