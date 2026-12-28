import { forgetBrowserAgentPage } from '@/lib/browser/agent-activity/browser-agent-activity-state'
import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import {
  isEntityOpenPending,
  pendingEditorEntityIds,
  pendingOpensAllRemoved
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
// Patch framed workspaces, reusing equal objects to avoid rerenders and retaining window-owned terminal/editor/page state.

import { BROWSER_TAB_LAYOUT_FIELDS } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { unseenMovedText, movedDraft } from '../../slices/editor/hydration/moved-project-edits'
import { linkMarkdownPreviewSources } from '../../slices/editor/file-ids/markdown-preview-source-links'
import { isEditorTabContentType } from '../../slices/editor/tabs/editor-tab-content-type'
import type { AppState } from '../../types'
import { frameFocusedGroupId } from './workspace-layout-frame-focused-group'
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
import {
  recordDraft,
  tabBucketDraft,
  type RecordDraft
} from '../../record-transitions/keyed-record-transitions'
import { verifyOpenFilesLazyScan } from '@/runtime/workspace-layout/testing/renderer-open-files-oracle-harness'
import type { DroppedTabRecordsState } from './frame-dropped-terminal-tab-records'
import {
  buildLayoutFrameEditorDraftPatch,
  type FrameEditorDraftStoreState
} from './frame-editor-draft-patch'
import { buildLayoutFrameTerminalPatch, keyedDraft, mergeById } from './frame-terminal-rows'
import {
  advanceFrameOutsideIndexesIfWarm,
  shownEditorEntities,
  shownEditorEntityOutside,
  shownOutside
} from './frame-records-shown-outside'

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
  | KeyedSlice
  | 'terminalLayoutsByTabId'
  | 'openFiles'
  | 'browserPagesByWorkspace'
  | 'remoteBrowserPageHandlesByPageId'
> &
  FrameEditorDraftStoreState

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
  held: HeldDrawnTabs = NO_HELD_TABS,
  /** Set when frames bring a text only with the file's tab. */
  arrivingFileIds: ReadonlySet<string> | false = false,
  /** Another window shows the workspace or some of its tabs, with their unsaved text. */
  isShownInAnotherWindow: (key: string) => boolean = () => false
): Partial<LayoutFrameStoreState & DroppedTabRecordsState> {
  advanceFrameOutsideIndexesIfWarm(state)
  const built = withHeldTabsAsDrawn(state, frameSlices, keys, held)
  const patch: Partial<LayoutFrameStoreState & DroppedTabRecordsState> = {}
  const keyedThrough = <V>(
    slice: KeyedSlice,
    draft: RecordDraft<V>,
    value: (key: string) => V | undefined
  ): void => {
    const rows = keyedDraft(draft)
    for (const key of keys) {
      rows.set(key, value(key))
    }
    const next = rows.finish()
    if (next !== state[slice]) {
      Object.assign(patch, { [slice]: next })
    }
  }
  const keyed = (slice: KeyedSlice, value: (key: string) => unknown): void =>
    keyedThrough(slice, recordDraft<unknown>(state[slice]), value)

  // Tab buckets name their changed tabs too, as the window's own tab writes do.
  keyedThrough('unifiedTabsByWorktree', tabBucketDraft(state.unifiedTabsByWorktree), (key) =>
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
  keyed('activeGroupIdByWorktree', (key) => frameFocusedGroupId(state, built, key))
  keyed('activeTabIdByWorktree', (key) => heldOr(key, 'terminal', built.activeTabIdByWorktree[key]))
  const pendingEntities = withoutSupersededOpens(state, built, keys, pendingEditorEntityIds())
  // The window's selected file stays while its tab is drawn or still opening: a rebuild restores only
  // files a restart would, so it would drop a selected diff.
  const selectedFileId = (key: string): string | null => {
    const fileId = state.activeFileIdByWorktree[key]
    const isDrawn = built.unifiedTabsByWorktree[key]?.some(
      (tab) => tab.entityId === fileId && isEditorTabContentType(tab.contentType)
    )
    const isOpening = fileId && pendingEntities.has(fileId) && isEntityOpenPending(key, fileId)
    return fileId && (isDrawn || isOpening) ? fileId : null
  }
  keyed(
    'activeFileIdByWorktree',
    (key) => selectedFileId(key) ?? heldOr(key, 'file', built.activeFileIdByWorktree[key])
  )
  keyed('activeBrowserTabIdByWorktree', (key) =>
    heldOr(key, 'browser', built.activeBrowserTabIdByWorktree[key])
  )
  keyed('activeTabTypeByWorktree', (key) =>
    selectedFileId(key) && state.activeTabTypeByWorktree[key] === 'editor'
      ? 'editor'
      : heldOr(key, 'tabType', built.activeTabTypeByWorktree[key])
  )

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

  // Keep window editor state. Frames carry edit-mode files; diff/preview/conflict records leave with their last tab, while unshown conflict-review selections stay.
  const builtFileIds = new Set(built.openFiles.map((file) => file.id))
  const heldFileIds = new Set(state.openFiles.map((file) => file.id))
  const shown = shownEditorEntities(state.unifiedTabsByWorktree, keys)
  const stillShown = shownEditorEntities(built.unifiedTabsByWorktree, keys)
  const editorElsewhere = shownEditorEntityOutside(state.unifiedTabsByWorktree, keys)
  const isDrawn = (id: string): boolean =>
    builtFileIds.has(id) || stillShown.has(id) || pendingEntities.has(id) || editorElsewhere(id)
  // Asks the frame, not `built`: a held tab keeps a workspace there that moved to another window.
  const leftThisWindow = (key: string): boolean =>
    frameSlices.groupsByWorktree[key] === undefined || isShownInAnotherWindow(key)
  let builtFileById: Map<string, AppState['openFiles'][number]> | null = null
  const keptFiles: AppState['openFiles'] = []
  const droppedFileIds: string[] = []
  for (const file of state.openFiles) {
    const wasShown = shown.has(file.id)
    const movedText =
      file.fromProjectMove === true ? unseenMovedText(file, state.editorDrafts) : undefined
    const drawn = (wasShown || movedText !== undefined) && isDrawn(file.id)
    const recover = movedText !== undefined && !drawn && !leftThisWindow(file.worktreeId)
    if (recover) {
      const drafts = (patch.strandedEditorDrafts ??= { ...state.strandedEditorDrafts })
      drafts[file.worktreeId] = [...(drafts[file.worktreeId] ?? []), movedDraft(file, movedText)]
    }
    if (drawn || (!wasShown && !recover)) {
      if (file.isUntitled === true && built.openFiles.length > 0) {
        builtFileById ??= new Map(built.openFiles.map((entry) => [entry.id, entry]))
        const builtFile = builtFileById.get(file.id)
        if (builtFile !== undefined && builtFile.isUntitled !== true) {
          keptFiles.push({ ...file, isUntitled: undefined, deleteUntouchedOnClose: undefined })
          continue
        }
      }
      keptFiles.push(file)
    } else {
      droppedFileIds.push(file.id)
    }
  }
  const addedFiles = built.openFiles.filter((file) => !heldFileIds.has(file.id))
  const { files: patchedFiles, patch: editorPatch } = buildLayoutFrameEditorDraftPatch({
    state: patch.strandedEditorDrafts
      ? { ...state, strandedEditorDrafts: patch.strandedEditorDrafts }
      : state,
    built,
    keptFiles,
    addedFiles,
    droppedFileIds,
    arrivingFileIds: arrivingFileIds || null
  })
  const files = linkMarkdownPreviewSources(patchedFiles)
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyOpenFilesLazyScan(state, built, keys, files, pendingEntities, leftThisWindow)
  }
  if (
    files.length !== state.openFiles.length ||
    files.some((file, index) => file !== state.openFiles[index])
  ) {
    patch.openFiles = files
  }
  Object.assign(patch, editorPatch)

  // Pages and handles are this window's: a frame brings those of a tab it has not seen and drops
  // those of a tab main closed.
  const builtBrowserTabIds = new Set(
    keys.flatMap((key) => (built.browserTabsByWorktree[key] ?? []).map((tab) => tab.id))
  )
  const browserTabElsewhere = shownOutside(state.browserTabsByWorktree, keys)
  const closedBrowserTabIds = keys.flatMap((key) =>
    (state.browserTabsByWorktree[key] ?? [])
      .filter((tab) => !builtBrowserTabIds.has(tab.id) && !browserTabElsewhere(tab.id))
      .map((tab) => tab.id)
  )
  const closedBrowserTabIdSet = closedBrowserTabIds.length > 0 ? new Set(closedBrowserTabIds) : null
  const closedPageIds = new Set(
    closedBrowserTabIds.flatMap((id) =>
      (state.browserPagesByWorkspace[id] ?? []).map((page) => page.id)
    )
  )
  closedPageIds.forEach(forgetBrowserAgentPage)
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

/**
 * A paired server's reply settles an open after main's later frames, so a frame may remove the tab
 * main drew for a still-pending open (a newer preview replaced it). Its clean record then leaves with
 * the tab, as one whose open had settled would; a draft keeps it.
 */
function withoutSupersededOpens(
  state: LayoutFrameStoreState,
  built: LayoutFrameSlices,
  keys: readonly string[],
  pendingEntities: ReadonlySet<string>
): ReadonlySet<string> {
  if (pendingEntities.size === 0) {
    return pendingEntities
  }
  const removedTabIds = new Set<string>()
  for (const key of keys) {
    const kept = new Set((built.unifiedTabsByWorktree[key] ?? []).map((tab) => tab.id))
    for (const tab of state.unifiedTabsByWorktree[key] ?? []) {
      if (!kept.has(tab.id) && pendingEntities.has(tab.entityId)) {
        removedTabIds.add(tab.id)
      }
    }
  }
  if (removedTabIds.size === 0) {
    return pendingEntities
  }
  const superseded = state.openFiles.filter(
    (file) =>
      pendingEntities.has(file.id) &&
      !file.isDirty &&
      state.editorDrafts?.[file.id] === undefined &&
      pendingOpensAllRemoved(file.id, removedTabIds)
  )
  if (superseded.length === 0) {
    return pendingEntities
  }
  const kept = new Set(pendingEntities)
  for (const file of superseded) {
    kept.delete(file.id)
  }
  return kept
}
