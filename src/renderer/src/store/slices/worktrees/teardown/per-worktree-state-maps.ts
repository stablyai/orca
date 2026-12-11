import type { AppState } from '../../../types'
import { omitRecordKeys } from './record-key-omission'

/**
 * Worktree-keyed records purged directly via `omitRecordKeys(state[key], worktreeIdSet)`
 * inside `buildFullWorktreePurgeState`.
 */
export const DIRECT_PER_WORKTREE_RECORD_KEYS = [
  'worktreeLineageById',
  'baseStatusByWorktreeId',
  'remoteBranchConflictByWorktreeId',
  'fileSearchStateByWorktree',
  'recentlyClosedBrowserTabsByWorktree',
  'pendingReconnectTabByWorktree',
  'rightSidebarExplorerViewByWorktree',
  'gitStatusByWorktree',
  'remoteStatusesByWorktree',
  'gitStatusHeadByWorktree',
  'gitRebaseIndexObservationByWorktree',
  'gitOperationRunIdentityByWorktree',
  'gitBranchLineTotalByWorktree',
  'gitIgnoredPathsByWorktree',
  'gitConflictOperationByWorktree',
  'trackedConflictPathsByWorktree',
  'gitBranchChangesByWorktree',
  'gitBranchCompareSummaryByWorktree',
  'gitBranchCompareRequestKeyByWorktree',
  'gitBranchCompareRequestStatusHeadByWorktree',
  'gitStatusHugeByWorktree',
  'gitStatusReadErrorByWorktree',
  'explorerDisplayRootByWorktree',
  'showDotfilesByWorktree',
  'gitGraphFiltersByWorktree',
  'notificationsMutedByWorktree',
  'expandedDirs',
  'recentlyClosedEditorTabsByWorktree',
  'recentlyClosedTerminalTabsByWorktree',
  'recentlyClosedTabKindsByWorktree',
  'defaultTerminalTabsAppliedByWorktreeId'
] as const satisfies readonly (keyof AppState)[]

export type DirectPerWorktreeRecordKey = (typeof DIRECT_PER_WORKTREE_RECORD_KEYS)[number]

/** Worktree-keyed layout/tab records purged by `removeWorktreeLayout`. */
export const LAYOUT_PER_WORKTREE_RECORD_KEYS = [
  'tabsByWorktree',
  'unifiedTabsByWorktree',
  'activeTabTypeByWorktree',
  'groupsByWorktree',
  'layoutByWorktree',
  'activeGroupIdByWorktree',
  'tabBarOrderByWorktree',
  'browserTabsByWorktree',
  'activeTabIdByWorktree',
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree'
] as const satisfies readonly (keyof AppState)[]

/**
 * Per-worktree records whose keys are bare worktree ids or workspace keys (`worktree:` / `folder:`).
 * Shared between stale-key discovery (`purgeHydratedWorktrees`) and `purgeWorktreeTerminalState`.
 */
export const PER_WORKTREE_RECORD_KEYS = [
  ...LAYOUT_PER_WORKTREE_RECORD_KEYS,
  'rightSidebarTabByWorktree',
  'workspaceLineageByChildKey',
  'contestedPrimaryHostBySessionKey',
  ...DIRECT_PER_WORKTREE_RECORD_KEYS
] as const satisfies readonly (keyof AppState)[]

/** Per-worktree records that may store host-qualified keys (`${hostId}|${worktreeId}`) alongside bare ids. */
export const HOST_QUALIFIED_PER_WORKTREE_RECORD_KEYS = [
  'deleteStateByWorktreeId',
  'lastVisitedAtByWorktreeId',
  'workspaceUnreadRaisedByMarkers',
  'workspacesMarkedUnreadByUser'
] as const satisfies readonly (keyof AppState)[]

export function omitDirectPerWorktreeRecords(
  s: AppState,
  worktreeIdSet: ReadonlySet<string>
): Partial<AppState> {
  const patch: Partial<AppState> = {}
  const omitField = <K extends DirectPerWorktreeRecordKey>(key: K): void => {
    const current: Record<string, unknown> | undefined = s[key]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every key in DIRECT_PER_WORKTREE_RECORD_KEYS is a string-keyed Record whose remaining entries keep their exact value type.
    patch[key] = omitRecordKeys(current, worktreeIdSet) as AppState[K]
  }
  for (const key of DIRECT_PER_WORKTREE_RECORD_KEYS) {
    omitField(key)
  }
  return patch
}
