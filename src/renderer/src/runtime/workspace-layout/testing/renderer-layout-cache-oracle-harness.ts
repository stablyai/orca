// Renderer-side cache oracle: checks lazy unshown tracking and incremental frame builds against full builds.

import type { AppState } from '@/store/types'
import {
  readRecordChanges,
  readTabMapChanges
} from '@/store/record-transitions/keyed-record-change-reads'
import type { LayoutFrameSlices } from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import {
  diffJsonValues,
  diffStringSets,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'
import {
  fullLayoutFrameBuildPatch,
  frameRetiredLocalRowBindingsPatch
} from '../frames/workspace-layout-frame-builds'
import { frameRowLiveBindingsPatch } from '../frames/frame-row-live-bindings'
import type { PendingWorkspaceChanges } from '../frames/workspace-layout-frame-pending'
import type { LayoutFrameApplyObservation } from './workspace-layout-frame-apply-observer'
import { shownFlushResult, shownFullBuild } from './frame-apply-live-titles'
import {
  failRendererLayoutCacheOracle,
  isRendererLayoutCacheOracleEnabled
} from './renderer-open-files-oracle-harness'

type ComparedFrameSlice = keyof LayoutFrameSlices | 'ptyIdsByTabId' | 'localOnlyScrollbackByTabId'

const FRAME_SLICES: readonly ComparedFrameSlice[] = [
  'tabsByWorktree',
  'terminalLayoutsByTabId',
  'ptyIdsByTabId',
  'localOnlyScrollbackByTabId',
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
): ReadonlyMap<ComparedFrameSlice, unknown> {
  const keySet = new Set(keys)
  const byKey = <T>(map: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(map).filter(([key]) => keySet.has(key)))
  const only = <T>(map: Record<string, T>, allowed: ReadonlySet<string>): Record<string, T> =>
    Object.fromEntries(Object.entries(map).filter(([id]) => allowed.has(id)))
  return new Map<ComparedFrameSlice, unknown>([
    ['tabsByWorktree', byKey(state.tabsByWorktree)],
    ['terminalLayoutsByTabId', only(state.terminalLayoutsByTabId, ids.tabIds)],
    ['ptyIdsByTabId', only(state.ptyIdsByTabId, ids.tabIds)],
    ['localOnlyScrollbackByTabId', only(state.localOnlyScrollbackByTabId, ids.tabIds)],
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

const KEYED_FRAME_RECORDS = [
  'tabsByWorktree',
  'unifiedTabsByWorktree',
  'groupsByWorktree',
  'layoutByWorktree',
  'activeGroupIdByWorktree',
  'activeTabIdByWorktree',
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree',
  'browserTabsByWorktree',
  'terminalLayoutsByTabId',
  'ptyIdsByTabId',
  'pendingStartupByTabId'
] as const satisfies readonly (keyof AppState)[]

const TAB_BUCKETS = new Set<string>(['tabsByWorktree', 'unifiedTabsByWorktree'])

/** A flush's addressed writes must name every key (and, for tab buckets, every row) they changed. */
function verifyFrameWriteProvenance(before: AppState, after: AppState): void {
  const diffs: string[] = []
  for (const slice of KEYED_FRAME_RECORDS) {
    const previous: Readonly<Record<string, unknown>> | undefined = before[slice]
    const next: Readonly<Record<string, unknown>> | undefined = after[slice]
    if (!previous || !next || previous === next) {
      continue
    }
    const changes = readRecordChanges(next, previous)
    if (changes?.kind !== 'addressed') {
      continue
    }
    const keys = new Set([...Object.keys(previous), ...Object.keys(next)])
    const unnamed = [...keys].filter((key) => next[key] !== previous[key] && !changes.keys.has(key))
    if (unnamed.length > 0) {
      diffs.push(`${slice}: changed keys the write did not name: ${JSON.stringify(unnamed)}`)
    }
    const tabs = TAB_BUCKETS.has(slice) ? readTabMapChanges(next, previous) : null
    if (tabs?.kind === 'addressed') {
      const rowsOf = (record: Readonly<Record<string, unknown>>, key: string) => {
        const value: unknown = record[key]
        const rows = new Map<string, unknown>()
        for (const row of Array.isArray(value) ? value : []) {
          if (row && typeof row === 'object' && 'id' in row && typeof row.id === 'string') {
            rows.set(row.id, row)
          }
        }
        return rows
      }
      for (const key of changes.keys) {
        const was = rowsOf(previous, key)
        const now = rowsOf(next, key)
        const rows = [...new Set([...was.keys(), ...now.keys()])].filter(
          (id) => was.get(id) !== now.get(id) && !tabs.tabIds.has(id)
        )
        if (rows.length > 0) {
          diffs.push(
            `${slice}[${key}]: changed rows the write did not name: ${JSON.stringify(rows)}`
          )
        }
      }
    }
  }
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle('renderer-frame-provenance', 'flush', diffs)
  }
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
    retiredLocalPtyIds,
    selectTakenMovedTabs,
    liveTitles
  } = observation
  if (Object.keys(cache).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  verifyFrameWriteProvenance(before, applied ?? after)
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
  const isHeld = (key: string, tabId: string): boolean =>
    isTabPaneTreeHeld(tabId) || held.isTabHeld(key, tabId)
  const boundPatch = bindsRows
    ? frameRowLiveBindingsPatch(builtState, cache, keys, isHeld, before.terminalLayoutsByTabId)
    : retiredLocalPtyIds
      ? frameRetiredLocalRowBindingsPatch(builtState, retiredLocalPtyIds, (key) =>
          keys.includes(key)
        )
      : {}
  const built = shownFullBuild(
    selectTakenMovedTabs(Object.assign({}, builtState, boundPatch)),
    before,
    keys,
    cache,
    liveTitles
  )
  // Compare pure flush output when available so synchronous store subscribers don't pollute the diff.
  const actual = shownFlushResult(applied ?? after, before, keys, liveTitles, applied !== undefined)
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
