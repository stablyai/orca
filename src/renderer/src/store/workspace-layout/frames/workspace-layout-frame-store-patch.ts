import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { pendingEditorEntityIds } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
// Patch framed workspaces, reusing equal objects to avoid rerenders and retaining window-owned terminal/editor/page state.

import { BROWSER_TAB_LAYOUT_FIELDS } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  sameJson,
  sameJsonExcluding
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { isEditorTabContentType } from '../../slices/editor/tabs/editor-tab-content-type'
import type { AppState } from '../../types'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import {
  NO_HELD_TABS,
  withHeldTabsAsDrawn,
  type HeldDrawnTabs
} from './workspace-layout-frame-held-tabs'
import {
  heldTabSelectionsByWorktree,
  type HeldTabSelection
} from './workspace-layout-frame-held-tab-selection'
import { markFullResync } from '../../record-transitions/keyed-record-transitions'
import { verifyOpenFilesLazyScan } from '@/runtime/workspace-layout/testing/renderer-open-files-oracle-harness'

/** Keep window spawn/recovery and live bindings; main publishes saved bindings until it owns live ones. */
const WINDOW_TERMINAL_TAB_FIELDS = [
  'ptyId',
  'pendingActivationSpawn',
  'recovery',
  'restoredFromSession',
  'agentLaunchPane'
] as const satisfies readonly (keyof TerminalTab)[]

type KeyedSlice =
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'groupsByWorktree'
  | 'layoutByWorktree'
  | 'activeGroupIdByWorktree'
  | 'activeTabIdByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeBrowserTabIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'browserTabsByWorktree'

export type LayoutFrameStoreState = Pick<
  AppState,
  | KeyedSlice
  | 'terminalLayoutsByTabId'
  | 'openFiles'
  | 'browserPagesByWorkspace'
  | 'remoteBrowserPageHandlesByPageId'
>

const WINDOW_TERMINAL_TAB_FIELD_SET = new Set<string>(WINDOW_TERMINAL_TAB_FIELDS)

function mergeTerminalRow(
  existing: TerminalTab | undefined,
  built: TerminalTab,
  newRowFields: (tabId: string) => Partial<TerminalTab> | null
): TerminalTab {
  if (!existing) {
    const fields = newRowFields(built.id)
    return fields ? { ...built, ...fields } : built
  }
  if (sameJsonExcluding(existing, built, WINDOW_TERMINAL_TAB_FIELD_SET)) {
    return existing
  }
  const merged: TerminalTab = { ...built, ptyId: existing.ptyId }
  for (const field of WINDOW_TERMINAL_TAB_FIELDS) {
    if (field === 'ptyId') {
      continue
    }
    if (existing[field] === undefined) {
      delete merged[field]
    } else {
      Object.assign(merged, { [field]: existing[field] })
    }
  }
  return merged
}

/** Each built record, or the store's when equal; the store's array when every record is. */
function mergeById<T extends { id: string }>(
  existing: T[] | undefined,
  built: readonly T[] | undefined,
  merge: (existing: T | undefined, built: T) => T = (current, next) =>
    current && sameJson(current, next) ? current : next
): T[] | undefined {
  if (!built) {
    return undefined
  }
  const byId = new Map(existing?.map((record) => [record.id, record]))
  const merged = built.map((record) => merge(byId.get(record.id), record))
  return existing &&
    existing.length === merged.length &&
    merged.every((record, index) => record === existing[index])
    ? existing
    : merged
}

const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || (Array.isArray(value) && value.length === 0)

function setKey<T>(
  map: Record<string, T>,
  key: string,
  value: T | undefined
): Record<string, T> | null {
  // A workspace with no records or selection of a kind may be listed empty or left out.
  if (isEmpty(map[key]) && isEmpty(value)) {
    return null
  }
  if (map[key] === value || (value !== undefined && key in map && sameJson(map[key], value))) {
    return null
  }
  if (value === undefined) {
    if (!(key in map)) {
      return null
    }
    const { [key]: _removed, ...rest } = map
    return rest
  }
  return { ...map, [key]: value }
}

/**
 * The store patch that shows `built` for `keys`; slices of other workspaces are untouched.
 * Returns only the slices that changed.
 */
export function buildLayoutFrameStorePatch(
  state: LayoutFrameStoreState,
  frameSlices: LayoutFrameSlices,
  keys: readonly string[],
  /** A tab whose pane layout stays as the store has it: the window's own pane command holds it. */
  keepsTerminalLayout: (tabId: string) => boolean = () => false,
  /** This window's own fields for a row the frame creates. */
  newRowFields: (tabId: string) => Partial<TerminalTab> | null = () => null,
  /** Tabs the window drew, closed or moved before main answered: they stay as the store has them. */
  held: HeldDrawnTabs = NO_HELD_TABS
): Partial<LayoutFrameStoreState> {
  const built = withHeldTabsAsDrawn(state, frameSlices, keys, held)
  const patch: Partial<LayoutFrameStoreState> = {}
  const keyed = (slice: KeyedSlice, value: (key: string) => unknown): void => {
    let next: Record<string, unknown> = state[slice]
    for (const key of keys) {
      next = setKey(next, key, value(key)) ?? next
    }
    if (next !== state[slice]) {
      // Cold path: main's layout frame is imported over these workspaces.
      Object.assign(patch, { [slice]: markFullResync(next, 'host-mirror-frame') })
    }
  }

  keyed('tabsByWorktree', (key) =>
    mergeById(state.tabsByWorktree[key], built.tabsByWorktree[key], (existing, next) =>
      mergeTerminalRow(existing, next, newRowFields)
    )
  )
  keyed('unifiedTabsByWorktree', (key) =>
    mergeById(state.unifiedTabsByWorktree[key], built.unifiedTabsByWorktree[key])
  )
  keyed('groupsByWorktree', (key) =>
    mergeById(state.groupsByWorktree[key], built.groupsByWorktree[key])
  )
  keyed('browserTabsByWorktree', (key) =>
    mergeById(
      state.browserTabsByWorktree[key],
      built.browserTabsByWorktree[key],
      (existing, next) => {
        if (!existing) {
          return next
        }
        // Page state is this window's; main holds only the tab's own fields.
        return BROWSER_TAB_LAYOUT_FIELDS.every((field) => sameJson(existing[field], next[field]))
          ? existing
          : {
              ...existing,
              ...Object.fromEntries(BROWSER_TAB_LAYOUT_FIELDS.map((f) => [f, next[f]]))
            }
      }
    )
  )
  const heldSelections = heldTabSelectionsByWorktree(state, frameSlices, built, keys, held)
  const heldOr = <K extends keyof HeldTabSelection>(
    key: string,
    field: K,
    fallback: HeldTabSelection[K]
  ) => (heldSelections.has(key) ? heldSelections.get(key)![field] : fallback)
  keyed('layoutByWorktree', (key) => built.layoutByWorktree[key])
  keyed('activeGroupIdByWorktree', (key) => built.activeGroupIdByWorktree[key])
  keyed('activeTabIdByWorktree', (key) => heldOr(key, 'terminal', built.activeTabIdByWorktree[key]))
  keyed('activeFileIdByWorktree', (key) => heldOr(key, 'file', built.activeFileIdByWorktree[key]))
  keyed('activeBrowserTabIdByWorktree', (key) =>
    heldOr(key, 'browser', built.activeBrowserTabIdByWorktree[key])
  )
  keyed('activeTabTypeByWorktree', (key) =>
    heldOr(key, 'tabType', built.activeTabTypeByWorktree[key])
  )

  const tabIdsOf = (tabs: Record<string, readonly TerminalTab[]>): Set<string> =>
    new Set(keys.flatMap((key) => (tabs[key] ?? []).map((tab) => tab.id)))
  let terminalLayouts = state.terminalLayoutsByTabId
  for (const tabId of new Set([
    ...tabIdsOf(state.tabsByWorktree),
    ...tabIdsOf(built.tabsByWorktree)
  ])) {
    if (
      keepsTerminalLayout(tabId) &&
      tabId in terminalLayouts &&
      tabId in built.terminalLayoutsByTabId
    ) {
      continue
    }
    terminalLayouts =
      setKey(terminalLayouts, tabId, built.terminalLayoutsByTabId[tabId]) ?? terminalLayouts
  }
  Object.assign(patch, terminalLayoutsPatch(state, terminalLayouts))

  const keySet = new Set(keys)
  // Keep window editor state. Frames carry edit-mode files; diff/preview/conflict records leave with their last tab, while unshown conflict-review selections stay.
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
  const pendingEntities = pendingEditorEntityIds()
  // Only scan other workspaces when a file in `openFiles` actually dropped from framed workspaces.
  let unframedEntities: Set<string> | null = null
  const getUnframedEntities = (): Set<string> =>
    (unframedEntities ??= new Set(
      Object.entries(state.unifiedTabsByWorktree).flatMap(([key, tabs]) =>
        keySet.has(key)
          ? []
          : tabs.flatMap((tab) => (isEditorTabContentType(tab.contentType) ? [tab.entityId] : []))
      )
    ))
  const keeps = (file: AppState['openFiles'][number]): boolean => {
    const entity = file.id
    return (
      builtFileIds.has(entity) ||
      stillShown.has(entity) ||
      !shown.has(entity) ||
      pendingEntities.has(entity) ||
      getUnframedEntities().has(entity)
    )
  }
  const files = [
    ...state.openFiles.filter(keeps),
    ...built.openFiles.filter((file) => !heldFileIds.has(file.id))
  ]
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyOpenFilesLazyScan(state, built, keys, files, pendingEntities)
  }
  if (
    files.length !== state.openFiles.length ||
    files.some((file, index) => file !== state.openFiles[index])
  ) {
    patch.openFiles = files
  }

  // Pages and handles are this window's: a frame brings those of a tab it has not seen and drops
  // those of a tab main closed.
  const builtBrowserTabIds = new Set(
    keys.flatMap((key) => (built.browserTabsByWorktree[key] ?? []).map((tab) => tab.id))
  )
  const closedBrowserTabIds = keys.flatMap((key) =>
    (state.browserTabsByWorktree[key] ?? [])
      .filter((tab) => !builtBrowserTabIds.has(tab.id))
      .map((tab) => tab.id)
  )
  const closedBrowserTabIdSet = closedBrowserTabIds.length > 0 ? new Set(closedBrowserTabIds) : null
  const closedPageIds = new Set(
    closedBrowserTabIds.flatMap((id) =>
      (state.browserPagesByWorkspace[id] ?? []).map((page) => page.id)
    )
  )
  const addedPages = Object.entries(built.browserPagesByWorkspace).filter(
    ([id]) => !(id in state.browserPagesByWorkspace) || closedBrowserTabIdSet?.has(id) === true
  )
  const addedHandles = Object.entries(built.remoteBrowserPageHandlesByPageId).filter(
    ([id]) => !(id in state.remoteBrowserPageHandlesByPageId) || closedPageIds.has(id)
  )
  if (closedBrowserTabIds.length > 0 || addedPages.length > 0) {
    const pages = { ...state.browserPagesByWorkspace }
    for (const id of closedBrowserTabIds) {
      delete pages[id]
    }
    for (const [id, list] of addedPages) {
      pages[id] = list
    }
    patch.browserPagesByWorkspace = pages
  }
  if (closedPageIds.size > 0 || addedHandles.length > 0) {
    const handles: AppState['remoteBrowserPageHandlesByPageId'] = Object.fromEntries([
      ...Object.entries(state.remoteBrowserPageHandlesByPageId).filter(
        ([id]) => !closedPageIds.has(id)
      ),
      ...addedHandles
    ])
    patch.remoteBrowserPageHandlesByPageId = annotateBrowserPageHandles(
      handles,
      [...closedPageIds, ...addedHandles.map(([id]) => id)],
      state.remoteBrowserPageHandlesByPageId
    )
  }
  return patch
}

/** The patch that shows `layouts` as the store's pane trees; empty when they are the store's. */
export function terminalLayoutsPatch(
  state: Pick<LayoutFrameStoreState, 'terminalLayoutsByTabId'>,
  layouts: LayoutFrameStoreState['terminalLayoutsByTabId']
): Partial<LayoutFrameStoreState> {
  if (layouts === state.terminalLayoutsByTabId) {
    return {}
  }
  // Cold path: pane trees are imported from main's layout frames.
  return { terminalLayoutsByTabId: markFullResync(layouts, 'host-mirror-frame') }
}
