import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { pendingEditorEntityIds } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
// Patch framed workspaces, reusing equal objects to avoid rerenders and retaining window-owned terminal/editor/page state.

import { BROWSER_TAB_LAYOUT_FIELDS } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { isEditorTabContentType } from '../../slices/editor/tabs/editor-tab-content-type'
import type { AppState } from '../../types'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import {
  NO_HELD_TABS,
  withHeldTabsAsDrawn,
  type HeldDrawnTabs
} from './workspace-layout-frame-held-tabs'
import { markFullResync } from '../../record-transitions/keyed-record-transitions'
import type { DroppedTabRecordsState } from './frame-dropped-terminal-tab-records'
import { buildLayoutFrameTerminalPatch, keyedDraft, mergeById } from './frame-terminal-rows'
import { shownOutside } from './frame-records-shown-outside'

export { terminalLayoutsPatch } from './frame-terminal-rows'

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
  KeyedSlice | 'terminalLayoutsByTabId' | 'openFiles' | 'browserPagesByWorkspace'
> &
  Pick<AppState, 'remoteBrowserPageHandlesByPageId'>

/**
 * The store patch that shows `built` for `keys`; slices of other workspaces are untouched.
 * Returns only the slices that changed.
 */
export function buildLayoutFrameStorePatch(
  state: LayoutFrameStoreState & DroppedTabRecordsState,
  frameSlices: LayoutFrameSlices,
  keys: readonly string[],
  /** A tab whose pane layout stays as the store has it: the window's own pane command holds it. */
  keepsTerminalLayout: (tabId: string) => boolean = () => false,
  /** This window's own fields for a row the frame creates. */
  newRowFields: (tabId: string) => Partial<TerminalTab> | null = () => null,
  /** Tabs the window drew, closed or moved before main answered: they stay as the store has them. */
  held: HeldDrawnTabs = NO_HELD_TABS
): Partial<LayoutFrameStoreState & DroppedTabRecordsState> {
  const built = withHeldTabsAsDrawn(state, frameSlices, keys, held)
  const patch: Partial<LayoutFrameStoreState & DroppedTabRecordsState> = {}
  const keyed = (slice: KeyedSlice, value: (key: string) => unknown): void => {
    const draft = keyedDraft<unknown>(state[slice])
    for (const key of keys) {
      draft.set(key, value(key))
    }
    const next = draft.finish()
    if (next !== state[slice]) {
      // Cold path: main's layout frame is imported over these workspaces.
      Object.assign(patch, { [slice]: markFullResync(next, 'host-mirror-frame') })
    }
  }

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
  for (const slice of [
    'layoutByWorktree',
    'activeGroupIdByWorktree',
    'activeTabIdByWorktree',
    'activeFileIdByWorktree',
    'activeBrowserTabIdByWorktree',
    'activeTabTypeByWorktree'
  ] as const) {
    keyed(slice, (key) => built[slice][key])
  }

  Object.assign(
    patch,
    buildLayoutFrameTerminalPatch(
      state,
      built,
      keys,
      keepsTerminalLayout,
      newRowFields,
      patch.activeTabIdByWorktree ?? state.activeTabIdByWorktree
    )
  )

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
  const getUnframedEntities = (): Set<string> => {
    if (unframedEntities) {
      return unframedEntities
    }
    unframedEntities = new Set<string>()
    for (const [key, tabs] of Object.entries(state.unifiedTabsByWorktree)) {
      if (!keySet.has(key)) {
        for (const tab of tabs) {
          if (isEditorTabContentType(tab.contentType)) {
            unframedEntities.add(tab.entityId)
          }
        }
      }
    }
    return unframedEntities
  }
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
  if (
    files.length !== state.openFiles.length ||
    files.some((file, index) => file !== state.openFiles[index])
  ) {
    patch.openFiles = files
  }

  // Pages and handles are this window's: a frame brings those of a tab it has not seen and drops
  // those of a tab main closed.
  const builtBrowserTabIds = new Set<string>()
  for (const key of keys) {
    for (const tab of built.browserTabsByWorktree[key] ?? []) {
      builtBrowserTabIds.add(tab.id)
    }
  }
  const closedBrowserTabIds: string[] = []
  const browserTabElsewhere = shownOutside(state.browserTabsByWorktree, keys)
  for (const key of keys) {
    for (const tab of state.browserTabsByWorktree[key] ?? []) {
      if (!builtBrowserTabIds.has(tab.id) && !browserTabElsewhere(tab.id)) {
        closedBrowserTabIds.push(tab.id)
      }
    }
  }
  const closedBrowserTabIdSet = closedBrowserTabIds.length > 0 ? new Set(closedBrowserTabIds) : null
  const closedPageIds = new Set<string>()
  for (const id of closedBrowserTabIds) {
    for (const page of state.browserPagesByWorkspace[id] ?? []) {
      closedPageIds.add(page.id)
    }
  }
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
    const handles: AppState['remoteBrowserPageHandlesByPageId'] = {}
    for (const [id, handle] of Object.entries(state.remoteBrowserPageHandlesByPageId)) {
      if (!closedPageIds.has(id)) {
        handles[id] = handle
      }
    }
    for (const [id, handle] of addedHandles) {
      handles[id] = handle
    }
    patch.remoteBrowserPageHandlesByPageId = annotateBrowserPageHandles(
      handles,
      [...closedPageIds, ...addedHandles.map(([id]) => id)],
      state.remoteBrowserPageHandlesByPageId
    )
  }
  return patch
}
