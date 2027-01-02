import { shallow } from '@/store/shallow'
import { omitWorktreeRecordKeys, selectEvictedWorktreeKeys } from '../bounded-worktree-record'
import type { EditorSlice } from '../types/editor-slice'
import {
  branchCompareMatchesStatusHead,
  createLoadingBranchCompareSummary,
  getKnownGitHead
} from './branch-compare-state'
import type { AppStoreGet, AppStoreSet } from '../../../types'

const MAX_GIT_BRANCH_COMPARE_WORKTREES = 32

export function createGitBranchCompareActions(
  set: AppStoreSet,
  _get: AppStoreGet
): Pick<
  EditorSlice,
  | 'gitBranchChangesByWorktree'
  | 'gitBranchCompareSummaryByWorktree'
  | 'gitBranchCompareRequestKeyByWorktree'
  | 'gitBranchCompareRequestStatusHeadByWorktree'
  | 'beginGitBranchCompareRequest'
  | 'setGitBranchCompareResult'
  | 'clearGitBranchCompare'
> {
  return {
    gitBranchChangesByWorktree: {},
    gitBranchCompareSummaryByWorktree: {},
    gitBranchCompareRequestKeyByWorktree: {},
    gitBranchCompareRequestStatusHeadByWorktree: {},
    beginGitBranchCompareRequest: (worktreeId, requestKey, baseRef, options) =>
      set((s) => ({
        gitBranchCompareRequestKeyByWorktree: {
          ...s.gitBranchCompareRequestKeyByWorktree,
          [worktreeId]: requestKey
        },
        gitBranchCompareRequestStatusHeadByWorktree: {
          ...s.gitBranchCompareRequestStatusHeadByWorktree,
          [worktreeId]: getKnownGitHead(s.gitStatusHeadByWorktree[worktreeId]) ?? null
        },
        ...(options?.preserveExistingSummary
          ? {}
          : {
              gitBranchCompareSummaryByWorktree: {
                ...s.gitBranchCompareSummaryByWorktree,
                [worktreeId]: createLoadingBranchCompareSummary(baseRef)
              }
            })
      })),
    setGitBranchCompareResult: (worktreeId, requestKey, result) =>
      set((s) => {
        if (s.gitBranchCompareRequestKeyByWorktree[worktreeId] !== requestKey) {
          return s
        }
        const statusHead = getKnownGitHead(s.gitStatusHeadByWorktree[worktreeId])
        const requestStatusHead = s.gitBranchCompareRequestStatusHeadByWorktree[worktreeId]
        // Why: never let a compare result computed before a status change overwrite a newer status snapshot.
        if (
          result.summary.status !== 'loading' &&
          statusHead !== undefined &&
          requestStatusHead !== statusHead &&
          !branchCompareMatchesStatusHead(result.summary, statusHead)
        ) {
          return s
        }
        const prevEntries = s.gitBranchChangesByWorktree[worktreeId]
        const prevSummary = s.gitBranchCompareSummaryByWorktree[worktreeId]
        const entriesUnchanged =
          prevEntries &&
          prevEntries.length === result.entries.length &&
          prevEntries.every(
            (e, i) =>
              e.path === result.entries[i].path &&
              e.status === result.entries[i].status &&
              e.oldPath === result.entries[i].oldPath &&
              e.executableBitChange === result.entries[i].executableBitChange &&
              e.added === result.entries[i].added &&
              e.removed === result.entries[i].removed
          )
        // Deepening a clone can move the merge base without moving either tip.
        const summaryUnchanged = shallow(prevSummary, result.summary)
        if (entriesUnchanged && summaryUnchanged) {
          return s
        }
        const evicted = selectEvictedWorktreeKeys(
          s.gitBranchCompareSummaryByWorktree,
          worktreeId,
          MAX_GIT_BRANCH_COMPARE_WORKTREES,
          s.activeWorktreeId
        )
        const nextChanges = entriesUnchanged
          ? omitWorktreeRecordKeys(s.gitBranchChangesByWorktree, evicted)
          : {
              ...omitWorktreeRecordKeys(s.gitBranchChangesByWorktree, evicted),
              [worktreeId]: result.entries
            }
        const nextSummary = summaryUnchanged
          ? omitWorktreeRecordKeys(s.gitBranchCompareSummaryByWorktree, evicted)
          : {
              ...omitWorktreeRecordKeys(s.gitBranchCompareSummaryByWorktree, evicted),
              [worktreeId]: result.summary
            }
        return {
          gitBranchChangesByWorktree: nextChanges,
          gitBranchCompareSummaryByWorktree: nextSummary,
          ...(evicted.length > 0
            ? {
                gitBranchCompareRequestKeyByWorktree: omitWorktreeRecordKeys(
                  s.gitBranchCompareRequestKeyByWorktree,
                  evicted
                ),
                gitBranchCompareRequestStatusHeadByWorktree: omitWorktreeRecordKeys(
                  s.gitBranchCompareRequestStatusHeadByWorktree,
                  evicted
                )
              }
            : {})
        }
      }),
    // Why: when the compare base resolves to "no base", drop any stale summary so the committed-changes section and "vs" row disappear instead of lingering.
    clearGitBranchCompare: (worktreeId) =>
      set((s) => {
        if (
          s.gitBranchCompareSummaryByWorktree[worktreeId] === undefined &&
          s.gitBranchChangesByWorktree[worktreeId] === undefined &&
          s.gitBranchCompareRequestKeyByWorktree[worktreeId] === undefined &&
          s.gitBranchCompareRequestStatusHeadByWorktree[worktreeId] === undefined
        ) {
          return s
        }
        const nextSummary = { ...s.gitBranchCompareSummaryByWorktree }
        const nextChanges = { ...s.gitBranchChangesByWorktree }
        const nextRequestKey = { ...s.gitBranchCompareRequestKeyByWorktree }
        const nextRequestHead = { ...s.gitBranchCompareRequestStatusHeadByWorktree }
        delete nextSummary[worktreeId]
        delete nextChanges[worktreeId]
        delete nextRequestKey[worktreeId]
        delete nextRequestHead[worktreeId]
        return {
          gitBranchCompareSummaryByWorktree: nextSummary,
          gitBranchChangesByWorktree: nextChanges,
          gitBranchCompareRequestKeyByWorktree: nextRequestKey,
          gitBranchCompareRequestStatusHeadByWorktree: nextRequestHead
        }
      })
  }
}
