import {
  omitWorktreeRecordKey as omitKey,
  setBoundedWorktreeRecordEntry
} from '../bounded-worktree-record'
import type { EditorSlice } from '../types/editor-slice'
import {
  areGitStatusEntriesEqual,
  areTrackedConflictMapsEqual,
  conflictOfOpenedFile,
  reconcileOpenFilesForStatus
} from './git-status-reconciliation'
import {
  branchCompareMatchesStatusHead,
  createLoadingBranchCompareSummary,
  getKnownGitHead
} from './branch-compare-state'
import { branchLineTotalAfterStatus } from './branch-line-total'
import { conflictsAfterStatus } from './git-status-conflicts'
import { flushEditorFrames, hasEditorFrameFlush } from '../buffers/editor-pending-flush'
import { closeDroppedEditorFileTabsThroughLayoutOwner } from '../tabs/editor-tab-close-through-layout-owner'
import { nextOperationMarkerMaps } from './git-status-operation-markers'
import { notifyUnchangedGitStatus } from './unchanged-git-status-listeners'
import { LEGACY_GIT_STATUS_LIMIT } from '#shared/git/status/git-status-limit'
import type { AppStoreGet, AppStoreSet } from '../../../types'

// Why: the conflict view unmounts a plugin's text frame, so a frame hands over its edits first; one that cannot is asked again at the next status.
function markFramedConflicts(
  set: AppStoreSet,
  get: AppStoreGet,
  worktreeId: string,
  fileIds: ReadonlySet<string>
): void {
  for (const fileId of fileIds) {
    void flushEditorFrames(get(), fileId).then((flushed) => {
      if (!flushed) {
        return
      }
      set((s) => {
        const entries = s.gitStatusByWorktree[worktreeId] ?? []
        return {
          openFiles: s.openFiles.map((file) => {
            if (file.id !== fileId || file.conflict) {
              return file
            }
            const entry = entries.findLast(({ path }) => path === file.relativePath)
            const conflict = conflictOfOpenedFile(file, entry)
            return conflict ? { ...file, conflict } : file
          })
        }
      })
    })
  }
}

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
      const framedFileIds = new Set<string>()
      set((s) => {
        const hadStatusEntry = Object.hasOwn(s.gitStatusByWorktree, worktreeId)
        const prevEntries = s.gitStatusByWorktree[worktreeId] ?? []
        const prevOperation = s.gitConflictOperationByWorktree[worktreeId] ?? 'unknown'
        const statusIsComplete = status.didHitLimit !== true
        const {
          entries: nextEntries,
          operation: nextOperation,
          tracked: nextTracked
        } = conflictsAfterStatus(
          status,
          prevOperation,
          s.trackedConflictPathsByWorktree[worktreeId]
        )

        const nextOpenFiles = reconcileOpenFilesForStatus(
          s.openFiles,
          worktreeId,
          nextEntries,
          statusIsComplete,
          (file) => {
            const framed = hasEditorFrameFlush(s, file.id)
            if (framed) {
              framedFileIds.add(file.id)
            }
            return framed
          }
        )
        const ownerUnchanged = s.gitStatusHostByWorktree[worktreeId] === ownerHostId
        const statusUnchanged = hadStatusEntry && areGitStatusEntriesEqual(prevEntries, nextEntries)
        const trackedUnchanged = areTrackedConflictMapsEqual(
          s.trackedConflictPathsByWorktree[worktreeId] ?? {},
          nextTracked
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
          ? { limit: Math.min(nextEntries.length, status.statusLimit ?? LEGACY_GIT_STATUS_LIMIT) }
          : undefined
        const hugeUnchanged = (prevHuge?.limit ?? null) === (nextHuge?.limit ?? null)

        const prevBranchLineTotal = s.gitBranchLineTotalByWorktree[worktreeId] ?? null
        const nextBranchLineTotal = branchLineTotalAfterStatus(prevBranchLineTotal, status)
        const branchLineTotalUnchanged = prevBranchLineTotal === nextBranchLineTotal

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
            : Object.keys(nextTracked).length === 0
              ? omitKey(s.trackedConflictPathsByWorktree, worktreeId)
              : { ...s.trackedConflictPathsByWorktree, [worktreeId]: nextTracked },
          gitBranchCompareSummaryByWorktree: nextBranchCompareSummaries,
          gitBranchChangesByWorktree: nextBranchChanges
        }
      })
      // A resolved deleted-side conflict drops its placeholder record; main closes its tab, and its frame drops it.
      if (filesBefore && filesBefore !== get().openFiles) {
        closeDroppedEditorFileTabsThroughLayoutOwner(get(), filesBefore, worktreeId)
      }
      markFramedConflicts(set, get, worktreeId, framedFileIds)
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
