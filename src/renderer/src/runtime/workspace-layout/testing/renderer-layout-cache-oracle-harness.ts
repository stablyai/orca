// Renderer-side cache oracle: checks lazy unshown tracking, lazy unframed editor scans, and full frame builds.

import { e2eConfig } from '@/app-shell/startup/e2e-config'
import type { AppState } from '@/store/types'
import type { LayoutFrameSlices } from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  diffJsonValues,
  diffStringSets,
  formatOracleMismatch,
  LAYOUT_CACHE_ORACLE_ENV,
  LayoutCacheOracleError,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { LayoutFrameStoreState } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'
import { fullLayoutFrameBuildPatch } from '../frames/workspace-layout-frame-builds'
import type { PendingWorkspaceChanges } from '../frames/workspace-layout-frame-pending'
import type { LayoutFrameApplyObservation } from './workspace-layout-frame-apply-observer'

const FRAME_SLICES: readonly (keyof LayoutFrameSlices)[] = [
  'tabsByWorktree',
  'terminalLayoutsByTabId',
  'activeTabIdByWorktree',
  'unifiedTabsByWorktree',
  'groupsByWorktree',
  'activeGroupIdByWorktree',
  'layoutByWorktree',
  'openFiles',
  'editorDrafts',
  'markdownFrontmatterVisible',
  'activeFileIdByWorktree',
  'browserTabsByWorktree',
  'browserPagesByWorkspace',
  'remoteBrowserPageHandlesByPageId',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree'
]

/** Active only when explicitly enabled on the main-owned path. Call sites also gate on e2e/test mode. */
export function isRendererLayoutCacheOracleEnabled(): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  if (e2eConfig.layoutCacheOracle) {
    return true
  }
  return typeof process !== 'undefined' && process.env?.[LAYOUT_CACHE_ORACLE_ENV] === '1'
}

export function failRendererLayoutCacheOracle(
  check: string,
  context: string,
  diffs: readonly string[]
): never {
  const message = formatOracleMismatch(check, context, diffs)
  console.error(message)
  if (typeof window !== 'undefined') {
    window.__orcaLayoutCacheOracleErrors ??= []
    window.__orcaLayoutCacheOracleErrors.push(message)
  }
  throw new LayoutCacheOracleError(message)
}

/** Verify lazy `unshown` tracking equals `{ key in cache | !shown.has(key) }` and `shown` has no stray keys. */
export function verifyRendererUnshownTracking(
  cache: WorkspaceLayoutCache,
  shown: ReadonlySet<string>,
  unshown: ReadonlySet<string>,
  stage: string,
  pending?: ReadonlyMap<string, PendingWorkspaceChanges>,
  candidates?: ReadonlySet<string>
): void {
  if (!isRendererLayoutCacheOracleEnabled()) {
    return
  }
  const cacheKeys = Object.keys(cache)
  if (cacheKeys.length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const diffs: string[] = []
  const expectedUnshown = cacheKeys.filter((key) => !shown.has(key))
  const unshownDiff = diffStringSets('unshown', unshown, expectedUnshown)
  if (unshownDiff) {
    diffs.push(unshownDiff)
  }
  const strayShown = [...shown].filter((key) => !(key in cache))
  if (strayShown.length > 0) {
    diffs.push(`shown has keys absent from cache: ${JSON.stringify(strayShown)}`)
  }
  if (candidates && pending) {
    const missingCandidates = cacheKeys.filter(
      (key) => (!shown.has(key) || pending.has(key)) && !candidates.has(key)
    )
    if (missingCandidates.length > 0) {
      diffs.push(`candidates missed keys requiring flush: ${JSON.stringify(missingCandidates)}`)
    }
  }
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle('renderer-unshown-tracking', stage, diffs)
  }
}

function recordsOf(
  state: AppState,
  keys: readonly string[]
): ReadonlyMap<keyof LayoutFrameSlices, unknown> {
  const keySet = new Set(keys)
  const byKey = <T>(map: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(map).filter(([key]) => keySet.has(key)))
  const tabIds = new Set(keys.flatMap((key) => (state.tabsByWorktree[key] ?? []).map((t) => t.id)))
  const files = state.openFiles.filter((file) => keySet.has(file.worktreeId))
  const fileIds = new Set(files.map((file) => file.id))
  const browserTabIds = new Set(
    keys.flatMap((key) => (state.browserTabsByWorktree[key] ?? []).map((tab) => tab.id))
  )
  const pageIds = new Set(
    [...browserTabIds].flatMap((id) => (state.browserPagesByWorkspace[id] ?? []).map((p) => p.id))
  )
  const only = <T>(map: Record<string, T>, ids: ReadonlySet<string>): Record<string, T> =>
    Object.fromEntries(Object.entries(map).filter(([id]) => ids.has(id)))
  return new Map<keyof LayoutFrameSlices, unknown>([
    ['tabsByWorktree', byKey(state.tabsByWorktree)],
    ['terminalLayoutsByTabId', only(state.terminalLayoutsByTabId, tabIds)],
    ['activeTabIdByWorktree', byKey(state.activeTabIdByWorktree)],
    ['unifiedTabsByWorktree', byKey(state.unifiedTabsByWorktree)],
    ['groupsByWorktree', byKey(state.groupsByWorktree)],
    ['activeGroupIdByWorktree', byKey(state.activeGroupIdByWorktree)],
    ['layoutByWorktree', byKey(state.layoutByWorktree)],
    ['openFiles', files],
    ['editorDrafts', only(state.editorDrafts, fileIds)],
    ['markdownFrontmatterVisible', only(state.markdownFrontmatterVisible, fileIds)],
    ['activeFileIdByWorktree', byKey(state.activeFileIdByWorktree)],
    ['browserTabsByWorktree', byKey(state.browserTabsByWorktree)],
    ['browserPagesByWorkspace', only(state.browserPagesByWorkspace, browserTabIds)],
    ['remoteBrowserPageHandlesByPageId', only(state.remoteBrowserPageHandlesByPageId, pageIds)],
    ['activeBrowserTabIdByWorktree', byKey(state.activeBrowserTabIdByWorktree)],
    ['activeTabTypeByWorktree', byKey(state.activeTabTypeByWorktree)]
  ])
}

/** Compare an incremental frame flush against a full save/Loader build for the flushed workspaces. */
export function verifyRendererFrameApply(observation: LayoutFrameApplyObservation): void {
  if (!isRendererLayoutCacheOracleEnabled()) {
    return
  }
  const {
    before,
    after,
    cache,
    changed,
    fullBuilt,
    rowFieldsTaken,
    held,
    hidesHosted,
    selectTakenMovedTabs
  } = observation
  if (Object.keys(cache).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const keys = changed.filter((key) => key in cache && !fullBuilt.includes(key))
  if (keys.length === 0) {
    return
  }
  const builtPatch = fullLayoutFrameBuildPatch(before, cache, keys, {
    keepsTerminalLayout: isTabPaneTreeHeld,
    hidesHosted,
    newRowFields: (tabId) => rowFieldsTaken.get(tabId) ?? null,
    held
  })
  const built = selectTakenMovedTabs(Object.assign({}, before, builtPatch))
  const whole = fullBuilt.length === 0
  const expected = whole ? null : recordsOf(built, keys)
  const shown = whole ? null : recordsOf(after, keys)
  const diffs: string[] = []
  for (const slice of FRAME_SLICES) {
    diffs.push(
      ...diffJsonValues(
        slice,
        shown ? shown.get(slice) : after[slice],
        expected ? expected.get(slice) : built[slice]
      )
    )
    if (diffs.length >= 8) {
      break
    }
  }
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle('renderer-frame-apply', `keys=[${keys.join(',')}]`, diffs)
  }
}

/** Verify lazy unframed editor-entity tracking matches an eager full-store scan. */
export function verifyOpenFilesLazyScan(
  state: LayoutFrameStoreState,
  built: LayoutFrameSlices,
  keys: readonly string[],
  actualFiles: readonly AppState['openFiles'][number][],
  pendingEntities: ReadonlySet<string>
): void {
  if (
    !isRendererLayoutCacheOracleEnabled() ||
    Object.keys(state.unifiedTabsByWorktree).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const keySet = new Set(keys)
  const builtFileIds = new Set(built.openFiles.map((file) => file.id))
  const heldFileIds = new Set(state.openFiles.map((file) => file.id))
  const editorEntities = (tabs: AppState['unifiedTabsByWorktree']): Set<string> =>
    new Set(
      keys.flatMap((key) =>
        (tabs[key] ?? []).flatMap((tab) =>
          isEditorTabContentType(tab.contentType) ? [tab.entityId] : []
        )
      )
    )
  const shown = editorEntities(state.unifiedTabsByWorktree)
  const stillShown = editorEntities(built.unifiedTabsByWorktree)
  const eagerUnframed = new Set<string>()
  for (const [key, tabs] of Object.entries(state.unifiedTabsByWorktree)) {
    if (!keySet.has(key)) {
      for (const tab of tabs) {
        if (isEditorTabContentType(tab.contentType)) {
          eagerUnframed.add(tab.entityId)
        }
      }
    }
  }
  const expectedFiles = [
    ...state.openFiles.filter(
      (file) =>
        builtFileIds.has(file.id) ||
        stillShown.has(file.id) ||
        !shown.has(file.id) ||
        pendingEntities.has(file.id) ||
        eagerUnframed.has(file.id)
    ),
    ...built.openFiles.filter((file) => !heldFileIds.has(file.id))
  ]
  const diffs = diffJsonValues(
    'openFiles',
    actualFiles.map((file) => file.id),
    expectedFiles.map((file) => file.id)
  )
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle(
      'renderer-open-files-lazy-scan',
      `keys=[${keys.join(',')}]`,
      diffs
    )
  }
}
