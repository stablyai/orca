import type { AppState } from '../../../types'
import type { HostScopedWorktreeKey } from '#shared/worktree/host-qualified-identity'
import type { WorktreeLayoutPatch } from '../../tabs/worktree-layout-lifecycle'
import { omitRecordKeys } from './record-key-omission'

/**
 * Worktree-keyed records purged directly via `omitRecordKeys(state[key], worktreeIdSet)`
 * inside `buildFullWorktreePurgeState`.
 */
const DIRECT_PER_WORKTREE_RECORD_KEYS = [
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
  'defaultTerminalTabsAppliedByWorktreeId',
  'sourceControlVisibleRowsByWorktree'
] as const satisfies readonly (keyof AppState)[]

type DirectPerWorktreeRecordKey = (typeof DIRECT_PER_WORKTREE_RECORD_KEYS)[number]

/** Per-worktree records that may store host-qualified keys (`${hostId}|${worktreeId}`) alongside bare ids. */
export const HOST_QUALIFIED_PER_WORKTREE_RECORD_KEYS = [
  'deleteStateByWorktreeId',
  'lastVisitedAtByWorktreeId',
  'workspaceUnreadRaisedByMarkers',
  'workspacesMarkedUnreadByUser'
] as const satisfies readonly (keyof AppState)[]

/** Fields whose name or record key type says they are keyed by worktree; others must be listed by hand. */
export type WorktreeKeyedField = {
  [K in keyof AppState]-?: AppState[K] extends (...args: never[]) => unknown
    ? never
    : K extends `${string}ByWorktree` | `${string}ByWorktreeId`
      ? K
      : [keyof AppState[K]] extends [never]
        ? never
        : [keyof AppState[K]] extends [HostScopedWorktreeKey]
          ? K
          : never
}[keyof AppState]

// A type error here names a field no list mentions; layout fields are removeWorktreeLayout's job.
type FieldLeftByPurge = Exclude<
  WorktreeKeyedField,
  | DirectPerWorktreeRecordKey
  | (typeof HOST_QUALIFIED_PER_WORKTREE_RECORD_KEYS)[number]
  | keyof WorktreeLayoutPatch
  | 'rightSidebarTabByWorktree'
>
const purgeDropsEveryField: [FieldLeftByPurge] extends [never] ? true : FieldLeftByPurge = true
void purgeDropsEveryField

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
