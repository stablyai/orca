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
  'gitStatusHostByWorktree',
  'remoteStatusesByWorktree',
  'gitStatusHeadByWorktree',
  'gitStatusIgnoreCaseByWorktree',
  'gitRebaseIndexObservationByWorktree',
  'gitOperationRunIdentityByWorktree',
  'gitPreparedCommitMessageByWorktree',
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
  'recentlyClosedChatTabsByWorktree',
  'defaultTerminalTabsAppliedByWorktreeId'
] as const satisfies readonly (keyof AppState)[]

export type DirectPerWorktreeRecordKey = (typeof DIRECT_PER_WORKTREE_RECORD_KEYS)[number]

/** Per-worktree records that may store host-qualified keys (`${hostId}|${worktreeId}`) alongside bare ids. */
export const HOST_QUALIFIED_PER_WORKTREE_RECORD_KEYS = [
  'deleteStateByWorktreeId',
  'lastVisitedAtByWorktreeId',
  'workspaceUnreadRaisedByMarkers',
  'workspacesMarkedUnreadByUser'
] as const satisfies readonly (keyof AppState)[]

/**
 * Every per-worktree record on `AppState` keyed by bare worktree id or workspace key (`worktree:` / `folder:`).
 * Shared between stale-key discovery (`purgeHydratedWorktrees`) and `purgeWorktreeTerminalState`.
 */
export function getPerWorktreeRecords(
  state: AppState
): readonly (Readonly<Record<string, unknown>> | undefined)[] {
  return [
    state.tabsByWorktree,
    state.unifiedTabsByWorktree,
    state.activeTabTypeByWorktree,
    state.groupsByWorktree,
    state.layoutByWorktree,
    state.activeGroupIdByWorktree,
    state.tabBarOrderByWorktree,
    state.browserTabsByWorktree,
    state.activeTabIdByWorktree,
    state.activeFileIdByWorktree,
    state.activeBrowserTabIdByWorktree,
    state.rightSidebarTabByWorktree,
    state.workspaceLineageByChildKey,
    state.contestedPrimaryHostBySessionKey,
    ...DIRECT_PER_WORKTREE_RECORD_KEYS.map((key) => state[key])
  ]
}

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
