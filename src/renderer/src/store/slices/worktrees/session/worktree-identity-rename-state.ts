import type { AppState } from '../../../types'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { remapBrowserPageDocLocation } from '../../../../../../shared/browser/workspaces/browser-page-doc-location'
import { splitWorktreeIdForFilesystem } from '../../../../../../shared/worktree/id'
import { rebaseFileUriInsideRoot } from '../../../../../../shared/file-links/file-uri-path'
import { rebasePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeIdFromVisitKey } from '@/lib/workspace/activation/worktree-visit-recency'
import {
  remapClosedTerminalTabSnapshotCwds,
  type ClosedTerminalTabSnapshot
} from '../../../terminals/tabs/recently-closed-terminal-tabs'
import '../../tabs/worktree-layout-lifecycle'
import { renameWorktreeLayoutKeys } from '../../tabs/rename-worktree-layout'
import { replaceRecordEntries } from '../../../record-transitions/keyed-record-transitions'
import type { ClosedEditorTabSnapshot } from '../../editor/types/open-file'
import { moveClosedEditorTab } from '../../editor/closing/local-closed-editor-tab'
import { renameCombinedDiffViewOwner } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'

// Inventory non-layout worktree-keyed maps; layout migrates separately, while surviving tab/file IDs keep their keys.
const WORKTREE_ID_KEYED_MAP_KEYS = [
  'worktreeLineageById',
  'deleteStateByWorktreeId',
  'baseStatusByWorktreeId',
  'remoteBranchConflictByWorktreeId',
  'fileSearchStateByWorktree',
  'recentlyClosedBrowserTabsByWorktree',
  'pendingReconnectTabByWorktree',
  'rightSidebarTabByWorktree',
  'rightSidebarExplorerViewByWorktree',
  'gitStatusByWorktree',
  'gitStatusHeadByWorktree',
  'gitRebaseIndexObservationByWorktree',
  'gitOperationRunIdentityByWorktree',
  'gitStatusReadErrorByWorktree',
  'gitBranchLineTotalByWorktree',
  'gitIgnoredPathsByWorktree',
  'gitConflictOperationByWorktree',
  'trackedConflictPathsByWorktree',
  'gitBranchChangesByWorktree',
  'gitBranchCompareSummaryByWorktree',
  'gitBranchCompareRequestKeyByWorktree',
  'gitBranchCompareRequestStatusHeadByWorktree',
  'explorerDisplayRootByWorktree',
  'showDotfilesByWorktree',
  'gitGraphFiltersByWorktree',
  'notificationsMutedByWorktree',
  'expandedDirs',
  'defaultTerminalTabsAppliedByWorktreeId',
  'recentlyClosedTabKindsByWorktree'
] as const satisfies readonly (keyof AppState)[]

/** Rekey worktree maps and valued pointers, preserving tab/file IDs; main counterpart is Store.migrateWorktreeIdentity in persistence.ts. */
export function buildWorktreeRenameState(
  s: AppState,
  oldWorktreeId: string,
  newWorktreeId: string
): Partial<AppState> {
  if (oldWorktreeId === newWorktreeId) {
    return {}
  }
  renameCombinedDiffViewOwner(oldWorktreeId, newWorktreeId)
  const renamed: Record<string, unknown> = {}
  const renameKey = <T>(
    key: keyof AppState,
    mapValue: (value: T) => T = (value) => value
  ): void => {
    const map = s[key as keyof AppState] as Record<string, unknown> | undefined
    if (!map || !(oldWorktreeId in map)) {
      return
    }
    const next = { ...map }
    next[newWorktreeId] = mapValue(next[oldWorktreeId] as T)
    delete next[oldWorktreeId]
    renamed[key] = next
  }
  const withNewWorktreeId = <T extends { worktreeId: string }>(value: T): T =>
    value.worktreeId === oldWorktreeId ? { ...value, worktreeId: newWorktreeId } : value
  const oldWorktreePath = splitWorktreeIdForFilesystem(oldWorktreeId)?.worktreePath
  const newWorktreePath = splitWorktreeIdForFilesystem(newWorktreeId)?.worktreePath
  const withNewBrowserWorktreeId = <T extends BrowserPage | BrowserWorkspace>(value: T): T => {
    const url =
      value.worktreeId === oldWorktreeId
        ? rebaseFileUriInsideRoot(value.url, oldWorktreePath, newWorktreePath)
        : null
    const renamedValue = url ? { ...withNewWorktreeId(value), url } : withNewWorktreeId(value)
    return value.docLocation?.worktreeId === oldWorktreeId
      ? {
          ...renamedValue,
          docLocation: remapBrowserPageDocLocation(
            value.docLocation,
            oldWorktreeId,
            newWorktreeId,
            oldWorktreePath,
            newWorktreePath
          )
        }
      : renamedValue
  }
  const movedPath = (path: string): string =>
    (oldWorktreePath && newWorktreePath
      ? rebasePathInsideRoot(path, oldWorktreePath, newWorktreePath)
      : null) ?? path
  const renameValueByKey: Partial<Record<(typeof WORKTREE_ID_KEYED_MAP_KEYS)[number], unknown>> = {
    recentlyClosedBrowserTabsByWorktree: (
      snapshots: { workspace: BrowserWorkspace; pages: BrowserPage[] }[]
    ) =>
      snapshots.map((snapshot) => ({
        ...snapshot,
        workspace: withNewBrowserWorktreeId(snapshot.workspace),
        pages: snapshot.pages.map(withNewBrowserWorktreeId)
      })),
    fileSearchStateByWorktree: (searchState: AppState['fileSearchStateByWorktree'][string]) => ({
      ...searchState,
      // The search draft stays keyed by the old id, so the renamed record must not claim it.
      active: false,
      resultOwner: searchState.resultOwner ? withNewWorktreeId(searchState.resultOwner) : null
    }),
    expandedDirs: (dirs: Set<string>) => new Set([...dirs].map(movedPath))
  }
  for (const key of WORKTREE_ID_KEYED_MAP_KEYS) {
    renameKey(key, renameValueByKey[key] as ((value: unknown) => unknown) | undefined)
  }
  // Recency keys may carry a host prefix. Preserve that prefix while moving
  // the path-derived id so a rename cannot merge host twins.
  const nextVisitRecency = { ...s.lastVisitedAtByWorktreeId }
  let visitRecencyChanged = false
  for (const [key, value] of Object.entries(s.lastVisitedAtByWorktreeId)) {
    const rawId = getWorktreeIdFromVisitKey(key)
    if (rawId !== oldWorktreeId) {
      continue
    }
    const nextKey =
      rawId === key ? newWorktreeId : `${key.slice(0, key.length - rawId.length)}${newWorktreeId}`
    nextVisitRecency[nextKey] = value
    delete nextVisitRecency[key]
    visitRecencyChanged = true
  }
  if (visitRecencyChanged) {
    renamed.lastVisitedAtByWorktreeId = nextVisitRecency
  }
  // Re-key on rename so a renamed worktree keeps its editor-undo + push/pull state.
  renameKey('recentlyClosedEditorTabsByWorktree', (files: ClosedEditorTabSnapshot[]) =>
    files.map((file) => moveClosedEditorTab(file, oldWorktreeId, newWorktreeId, movedPath))
  )
  // Remap absolute startupCwd in reopen snapshots or Cmd+Shift+T spawns into the vanished old directory.
  renameKey('recentlyClosedTerminalTabsByWorktree', (snapshots: ClosedTerminalTabSnapshot[]) =>
    oldWorktreePath && newWorktreePath
      ? remapClosedTerminalTabSnapshotCwds(snapshots, oldWorktreePath, newWorktreePath)
      : snapshots
  )
  renameKey('remoteStatusesByWorktree')

  const currentBrowserPagesByWorkspace = s.browserPagesByWorkspace ?? {}
  const browserPagesByWorkspace = Object.values(currentBrowserPagesByWorkspace).some((pages) =>
    pages.some(
      (page) => page.worktreeId === oldWorktreeId || page.docLocation?.worktreeId === oldWorktreeId
    )
  )
    ? Object.fromEntries(
        Object.entries(currentBrowserPagesByWorkspace).map(([workspaceId, pages]) => [
          workspaceId,
          pages.map(withNewBrowserWorktreeId)
        ])
      )
    : s.browserPagesByWorkspace
  const currentRecentlyClosedBrowserPagesByWorkspace = s.recentlyClosedBrowserPagesByWorkspace ?? {}
  const recentlyClosedBrowserPagesByWorkspace = Object.values(
    currentRecentlyClosedBrowserPagesByWorkspace
  ).some((pages) =>
    pages.some(
      (page) => page.worktreeId === oldWorktreeId || page.docLocation?.worktreeId === oldWorktreeId
    )
  )
    ? Object.fromEntries(
        Object.entries(currentRecentlyClosedBrowserPagesByWorkspace).map(([workspaceId, pages]) => [
          workspaceId,
          pages.map(withNewBrowserWorktreeId)
        ])
      )
    : s.recentlyClosedBrowserPagesByWorkspace
  let everActivated = s.everActivatedWorktreeIds
  if (everActivated.has(oldWorktreeId)) {
    everActivated = new Set(everActivated)
    everActivated.delete(oldWorktreeId)
    everActivated.add(newWorktreeId)
  }
  const pendingReconnectWorktreeIds = s.pendingReconnectWorktreeIds?.includes(oldWorktreeId)
    ? s.pendingReconnectWorktreeIds.map((id) => (id === oldWorktreeId ? newWorktreeId : id))
    : s.pendingReconnectWorktreeIds
  // Repoint worktreeId values in non-worktree-keyed close records: stale terminal tombstones fail matching; stale browser intents read selector_not_found as final and disappear, resurrecting closed surfaces.
  const repointRows = <T extends { worktreeId: string }>(
    rows: readonly T[]
  ): { rows: T[]; changed: boolean } => {
    let changed = false
    const next = rows.map((row) => {
      if (row.worktreeId !== oldWorktreeId) {
        return row
      }
      changed = true
      return { ...row, worktreeId: newWorktreeId }
    })
    return { rows: next, changed }
  }
  const currentClosedTombstones = s.closedTerminalTabTombstonesByTabId ?? {}
  const closedTombstoneEntries = repointRows(
    Object.entries(currentClosedTombstones).map(([tabId, tombstone]) => ({ ...tombstone, tabId }))
  )
  const closedTerminalTabTombstonesByTabId = closedTombstoneEntries.changed
    ? Object.fromEntries(
        closedTombstoneEntries.rows.map(({ tabId, ...tombstone }) => [tabId, tombstone])
      )
    : s.closedTerminalTabTombstonesByTabId
  const repointRowsByEnvironment = <T extends { worktreeId: string }>(
    current: Record<string, T[]> | undefined
  ): Record<string, T[]> | null => {
    let changed = false
    const next = Object.fromEntries(
      Object.entries(current ?? {}).map(([environmentId, intents]) => {
        const repointed = repointRows(intents)
        changed = changed || repointed.changed
        return [environmentId, repointed.changed ? repointed.rows : intents]
      })
    )
    return changed ? next : null
  }
  const clientHostedBrowserCloseIntentsByEnvironment = repointRowsByEnvironment(
    s.clientHostedBrowserCloseIntentsByEnvironment
  )
  const pairedTerminalTabCloseIntentsByEnvironment = repointRowsByEnvironment(
    s.pairedTerminalTabCloseIntentsByEnvironment
  )
  const currentSleepingAgentSessionsByPaneKey = s.sleepingAgentSessionsByPaneKey ?? {}
  const repointedSleepingSessions = Object.entries(currentSleepingAgentSessionsByPaneKey).flatMap(
    ([paneKey, record]) =>
      record.worktreeId === oldWorktreeId
        ? [[paneKey, { ...record, worktreeId: newWorktreeId }] as const]
        : []
  )
  const sleepingAgentSessionsByPaneKey =
    repointedSleepingSessions.length > 0
      ? replaceRecordEntries(currentSleepingAgentSessionsByPaneKey, repointedSleepingSessions)
      : s.sleepingAgentSessionsByPaneKey
  // Groups keep their ids across the rename, so their chooser marks move with them.
  const splitLandingGroupIds = Object.values(s.splitLandingGroupIds ?? {}).includes(oldWorktreeId)
    ? Object.fromEntries(
        Object.entries(s.splitLandingGroupIds).map(([groupId, worktreeId]) => [
          groupId,
          worktreeId === oldWorktreeId ? newWorktreeId : worktreeId
        ])
      )
    : s.splitLandingGroupIds

  return {
    ...renameWorktreeLayoutKeys(
      s,
      oldWorktreeId,
      newWorktreeId,
      withNewBrowserWorktreeId,
      movedPath
    ),
    ...(renamed as Partial<AppState>),
    ...(browserPagesByWorkspace !== s.browserPagesByWorkspace ? { browserPagesByWorkspace } : {}),
    ...(recentlyClosedBrowserPagesByWorkspace !== s.recentlyClosedBrowserPagesByWorkspace
      ? { recentlyClosedBrowserPagesByWorkspace }
      : {}),
    ...(everActivated !== s.everActivatedWorktreeIds
      ? { everActivatedWorktreeIds: everActivated }
      : {}),
    ...(pendingReconnectWorktreeIds !== s.pendingReconnectWorktreeIds
      ? { pendingReconnectWorktreeIds }
      : {}),
    ...(sleepingAgentSessionsByPaneKey !== s.sleepingAgentSessionsByPaneKey
      ? { sleepingAgentSessionsByPaneKey }
      : {}),
    ...(splitLandingGroupIds !== s.splitLandingGroupIds ? { splitLandingGroupIds } : {}),
    ...(closedTerminalTabTombstonesByTabId !== s.closedTerminalTabTombstonesByTabId
      ? { closedTerminalTabTombstonesByTabId }
      : {}),
    ...(clientHostedBrowserCloseIntentsByEnvironment
      ? { clientHostedBrowserCloseIntentsByEnvironment }
      : {}),
    ...(pairedTerminalTabCloseIntentsByEnvironment
      ? { pairedTerminalTabCloseIntentsByEnvironment }
      : {}),
    ...(s.activeWorktreeId === oldWorktreeId ? { activeWorktreeId: newWorktreeId } : {}),
    // The active workspace key derives from the worktree id, so keep it in sync when the active worktree is renamed.
    ...(s.activeWorkspaceKey === worktreeWorkspaceKey(oldWorktreeId)
      ? { activeWorkspaceKey: worktreeWorkspaceKey(newWorktreeId) }
      : {}),
    ...(s.renamingWorktreeId?.worktreeId === oldWorktreeId
      ? { renamingWorktreeId: { ...s.renamingWorktreeId, worktreeId: newWorktreeId } }
      : {})
  }
}
