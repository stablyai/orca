// Renderer-side cache oracle: checks lazy unshown tracking and incremental frame builds against full builds.

import type { AppState } from '@/store/types'
import type { LayoutFrameSlices } from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import {
  diffJsonValues,
  diffStringSets,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'
import { fullLayoutFrameBuildPatch } from '../frames/workspace-layout-frame-builds'
import { frameRowLiveBindingsPatch } from '../frames/frame-row-live-bindings'
import type { PendingWorkspaceChanges } from '../frames/workspace-layout-frame-pending'
import type { LayoutFrameApplyObservation } from './workspace-layout-frame-apply-observer'
import {
  failRendererLayoutCacheOracle,
  isRendererLayoutCacheOracleEnabled
} from './renderer-open-files-oracle-harness'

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

type SharedChildIds = {
  tabIds: ReadonlySet<string>
  fileIds: ReadonlySet<string>
  browserTabIds: ReadonlySet<string>
  pageIds: ReadonlySet<string>
}

/** Collect child IDs across before, actual, and built so leftover records dropped from tabs still get compared. */
function collectSharedChildIds(
  states: readonly AppState[],
  keys: readonly string[]
): SharedChildIds {
  const keySet = new Set(keys)
  const tabIds = new Set<string>()
  const fileIds = new Set<string>()
  const browserTabIds = new Set<string>()
  const pageIds = new Set<string>()
  for (const state of states) {
    for (const key of keys) {
      for (const tab of state.tabsByWorktree[key] ?? []) {
        tabIds.add(tab.id)
      }
      for (const tab of state.browserTabsByWorktree[key] ?? []) {
        browserTabIds.add(tab.id)
      }
    }
    for (const file of state.openFiles) {
      if (keySet.has(file.worktreeId)) {
        fileIds.add(file.id)
      }
    }
  }
  for (const state of states) {
    for (const id of browserTabIds) {
      for (const page of state.browserPagesByWorkspace[id] ?? []) {
        pageIds.add(page.id)
      }
    }
  }
  return { tabIds, fileIds, browserTabIds, pageIds }
}

function recordsOf(
  state: AppState,
  keys: readonly string[],
  ids: SharedChildIds
): ReadonlyMap<keyof LayoutFrameSlices, unknown> {
  const keySet = new Set(keys)
  const byKey = <T>(map: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(map).filter(([key]) => keySet.has(key)))
  const only = <T>(map: Record<string, T>, allowed: ReadonlySet<string>): Record<string, T> =>
    Object.fromEntries(Object.entries(map).filter(([id]) => allowed.has(id)))
  return new Map<keyof LayoutFrameSlices, unknown>([
    ['tabsByWorktree', byKey(state.tabsByWorktree)],
    ['terminalLayoutsByTabId', only(state.terminalLayoutsByTabId, ids.tabIds)],
    ['activeTabIdByWorktree', byKey(state.activeTabIdByWorktree)],
    ['unifiedTabsByWorktree', byKey(state.unifiedTabsByWorktree)],
    ['groupsByWorktree', byKey(state.groupsByWorktree)],
    ['activeGroupIdByWorktree', byKey(state.activeGroupIdByWorktree)],
    ['layoutByWorktree', byKey(state.layoutByWorktree)],
    ['openFiles', state.openFiles.filter((file) => keySet.has(file.worktreeId))],
    ['editorDrafts', only(state.editorDrafts, ids.fileIds)],
    ['markdownFrontmatterVisible', only(state.markdownFrontmatterVisible, ids.fileIds)],
    ['activeFileIdByWorktree', byKey(state.activeFileIdByWorktree)],
    ['browserTabsByWorktree', byKey(state.browserTabsByWorktree)],
    ['browserPagesByWorkspace', only(state.browserPagesByWorkspace, ids.browserTabIds)],
    ['remoteBrowserPageHandlesByPageId', only(state.remoteBrowserPageHandlesByPageId, ids.pageIds)],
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
    applied,
    cache,
    changed,
    fullBuilt,
    rowFieldsTaken,
    held,
    hidesHosted,
    bindsRows,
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
  const builtState = Object.assign({}, before, builtPatch)
  const boundPatch = bindsRows
    ? frameRowLiveBindingsPatch(
        builtState,
        cache,
        keys,
        (key, tabId) => isTabPaneTreeHeld(tabId) || held.isTabHeld(key, tabId)
      )
    : {}
  const built = selectTakenMovedTabs(Object.assign({}, builtState, boundPatch))
  // Compare pure flush output when available so synchronous store subscribers don't pollute the diff.
  const actual = applied ?? after
  const whole = fullBuilt.length === 0
  const sharedIds = whole ? null : collectSharedChildIds([before, actual, built], keys)
  const expected = sharedIds ? recordsOf(built, keys, sharedIds) : null
  const shown = sharedIds ? recordsOf(actual, keys, sharedIds) : null
  const diffs: string[] = []
  for (const slice of FRAME_SLICES) {
    diffs.push(
      ...diffJsonValues(
        slice,
        shown ? shown.get(slice) : actual[slice],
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
