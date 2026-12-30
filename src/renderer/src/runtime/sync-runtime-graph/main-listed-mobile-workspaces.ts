// Incremental set of workspaces whose terminals main does not list on main-owned layout builds.

import type { AppState } from '@/store/types'
import {
  isOwnWorkspaceKey,
  ownWorkspaceKeys
} from '@/lib/workspace/ownership/own-workspace-entries'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { isRendererLayoutCacheOracleEnabled } from '../workspace-layout/testing/renderer-open-files-oracle-harness'
import { verifyMemoizedView } from '../workspace-layout/testing/renderer-memo-oracles'
import { getMobileSessionWorktreeIds, graphState } from './graph-state'
import { mainListsWorkspaceTerminals } from './main-owned-terminal-list'
import {
  OWNER_FIELDS,
  sameCatalogOwnership,
  snapshotCatalogOwnerState
} from './catalog-owner-equality'
import { getOpenFileIndexes } from './mobile-session-inputs'

function sameOwnerSources(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function addAddressedKeys(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  touched: Set<string>
): boolean {
  if (before === after) {
    return true
  }
  const changes = readRecordChanges(after, before)
  if (!changes || changes.kind !== 'addressed') {
    return false
  }
  for (const key of changes.keys) {
    touched.add(key)
  }
  return true
}

function hasAnyMobileSurface(
  state: AppState,
  browserTabsByWorktree: AppState['browserTabsByWorktree'],
  worktreeId: string
): boolean {
  return (
    Object.hasOwn(state.tabsByWorktree, worktreeId) ||
    Object.hasOwn(state.groupsByWorktree, worktreeId) ||
    Object.hasOwn(state.unifiedTabsByWorktree, worktreeId) ||
    Object.hasOwn(browserTabsByWorktree, worktreeId) ||
    getOpenFileIndexes(state.openFiles).idsByWorktree.has(worktreeId)
  )
}

/** Maintain the non-main-listed workspace set incrementally to skip 1,900-workspace ownership scans. */
export function resolveNonMainMobileWorkspaces(
  state: AppState,
  browserTabsByWorktree: AppState['browserTabsByWorktree']
): ReadonlySet<string> {
  const ownerSources = OWNER_FIELDS.map((field) => state[field])
  const nextSurfaceMaps = [
    state.tabsByWorktree,
    state.groupsByWorktree,
    state.unifiedTabsByWorktree,
    browserTabsByWorktree
  ] as const
  const memo =
    graphState.mobileSessionPublicationSources === null ? null : graphState.mainListedWorkspacesMemo
  if (
    memo &&
    (sameOwnerSources(memo.ownerSources, ownerSources) ||
      sameCatalogOwnership(memo.ownerState, state))
  ) {
    const touched = new Set<string>()
    const addressed =
      addAddressedKeys(memo.surfaceMaps[0], nextSurfaceMaps[0], touched) &&
      addAddressedKeys(memo.surfaceMaps[1], nextSurfaceMaps[1], touched) &&
      addAddressedKeys(memo.surfaceMaps[2], nextSurfaceMaps[2], touched) &&
      addAddressedKeys(memo.surfaceMaps[3], nextSurfaceMaps[3], touched)
    if (addressed) {
      if (memo.openFilesSnapshot !== state.openFiles) {
        for (const file of memo.openFilesSnapshot) {
          touched.add(file.worktreeId)
        }
        for (const file of state.openFiles) {
          touched.add(file.worktreeId)
        }
      }
      if (
        memo.activeWorktree !== state.activeWorktreeId ||
        memo.activeExecutionHost !== state.activeWorkspaceExecutionHostId
      ) {
        if (memo.activeWorktree) {
          touched.add(memo.activeWorktree)
        }
        if (state.activeWorktreeId) {
          touched.add(state.activeWorktreeId)
        }
      }
      for (const key of touched) {
        if (
          !isOwnWorkspaceKey(key) ||
          !hasAnyMobileSurface(state, browserTabsByWorktree, key) ||
          mainListsWorkspaceTerminals(state, key)
        ) {
          memo.nonMainWorkspaces.delete(key)
          graphState.mobileSessionSnapshotCacheByWorktree.delete(key)
        } else {
          memo.nonMainWorkspaces.add(key)
        }
      }
      memo.ownerSources = ownerSources
      memo.ownerState = snapshotCatalogOwnerState(state)
      memo.activeWorktree = state.activeWorktreeId
      memo.activeExecutionHost = state.activeWorkspaceExecutionHostId
      memo.surfaceMaps = nextSurfaceMaps
      memo.openFilesSnapshot = state.openFiles
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isRendererLayoutCacheOracleEnabled() &&
        ownWorkspaceKeys(state.unifiedTabsByWorktree).length <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
      ) {
        const actual = [...memo.nonMainWorkspaces].sort()
        verifyMemoizedView('incremental-non-main-mobile-workspaces', JSON.stringify(actual), () =>
          [...getMobileSessionWorktreeIds(state, browserTabsByWorktree)]
            .filter((id) => !mainListsWorkspaceTerminals(state, id))
            .sort()
        )
      }
      return memo.nonMainWorkspaces
    }
  }
  const worktreeIds = getMobileSessionWorktreeIds(state, browserTabsByWorktree)
  const nonMainWorkspaces = new Set<string>()
  for (const worktreeId of worktreeIds) {
    if (mainListsWorkspaceTerminals(state, worktreeId)) {
      graphState.mobileSessionSnapshotCacheByWorktree.delete(worktreeId)
    } else {
      nonMainWorkspaces.add(worktreeId)
    }
  }
  graphState.mainListedWorkspacesMemo = {
    ownerSources,
    ownerState: snapshotCatalogOwnerState(state),
    activeWorktree: state.activeWorktreeId,
    activeExecutionHost: state.activeWorkspaceExecutionHostId,
    surfaceMaps: nextSurfaceMaps,
    openFilesSnapshot: state.openFiles,
    nonMainWorkspaces
  }
  return nonMainWorkspaces
}
