// Window writes OpenFile immediately but selects proposed tabs only after main frames draw them. Tab consumers wait via afterPendingTab.

import type { MarkdownDropReadScope } from '../../../../../../shared/document-preview/doc-preview-file-access'
import {
  markdownDropTabScope,
  setMarkdownDropTabScope,
  forgetMarkdownDropTabScope
} from './markdown-drop-tab-scope'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  sendLayoutApply,
  type WindowLayoutCommand
} from '@/runtime/workspace-layout/commands/layout-apply-send'
import {
  beginPendingTab,
  isPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { newGroupSplitOf } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import type { AppState } from '../../../types'
import type { EditorPlacementDecision, EditorTabSelection, OpenFile } from '../types/open-file'
import { isEditorTabContentType, type EditorTabContentType } from './editor-tab-content-type'
import { restorableEditorFile } from './editor-tab-layout-owner'
import { previewHoldsDraft } from './replaceable-preview-tab'
import { layoutEditorViewOfOpenFile } from './open-file-layout-view'
import { layoutFrameWorkspace } from '@/runtime/workspace-layout/frames/layout-frame-workspaces'
import { editorTabFile } from '../../../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { sameJson } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import {
  publishEditorFile,
  publishEditorView
} from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

type EditorTabOpen = {
  fixedTabId?: string
  fileId: string
  worktreeId: string
  contentType: EditorTabContentType
  isPreview: boolean
  /** The group the window resolved; a dead or missing one falls back as today's create does. */
  groupId: string | undefined
  selection: EditorTabSelection
  index?: number
  /** Today's draw, for a twin main may route to a paired server. */
  drawHere: (tabId: string) => Pick<Tab, 'id'> | undefined
  onDecision?: (decision: EditorPlacementDecision) => void
  markdownDropReadScope?: MarkdownDropReadScope
}

/** What lets a reload or a second client rebuild the tab: an edit file's record, any view. */
export function editorTabContent(
  file: OpenFile,
  placementWorkspaceId = file.worktreeId,
  markdownDropReadScope?: MarkdownDropReadScope
): Pick<Extract<WindowLayoutCommand, { type: 'openEditorTab' }>, 'file' | 'view'> {
  const baseView = layoutEditorViewOfOpenFile(file, placementWorkspaceId)
  const view =
    baseView?.view.mode === 'markdown-preview' && markdownDropReadScope
      ? { ...baseView, view: { ...baseView.view, markdownDropReadScope } }
      : baseView
  return {
    ...(file.mode === 'edit' && placementWorkspaceId === file.worktreeId
      ? { file: restorableEditorFile(file) }
      : {}),
    ...(view ? { view } : {})
  }
}

function openFileOf(state: AppState, fileId: string): OpenFile | undefined {
  return state.openFiles.find((file) => file.id === fileId)
}

/** A live group of the window's, else its active one, else a root group frames then draw. */
function placementGroupId(
  state: AppState,
  worktreeId: string,
  groupId: string | undefined
): string | undefined {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const live = (id: string | undefined): id is string =>
    id !== undefined && groups.some((group) => group.id === id)
  if (live(groupId)) {
    return groupId
  }
  const active = state.activeGroupIdByWorktree[worktreeId]
  if (live(active)) {
    return active
  }
  return groups[0]?.id ?? state.ensureWorktreeRootGroup?.(worktreeId)
}

/**
 * Before a preview open: the group's previews holding an unsaved draft lost their promotion (an edit
 * before its frame, a refused or failed ask), so they are asked again; main applies calls in order,
 * so those land first. Their ids go with the open too, as main's own guard.
 */
function keepDraftPreviewsBeforeOpen(
  state: AppState,
  worktreeId: string,
  groupId: string | undefined
): string[] {
  const holdingDraft = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) => (!groupId || tab.groupId === groupId) && previewHoldsDraft(state, tab)
  )
  for (const tab of holdingDraft) {
    state.makePreviewFilePermanent(tab.entityId, tab.id)
  }
  return holdingDraft.map((tab) => tab.id)
}

/** Return proposed tab ID; null for paired-owned layouts/missing OpenFile means caller draws directly. */
export function openEditorTabThroughLayoutOwner(
  state: AppState,
  open: EditorTabOpen
): string | null {
  const { fileId, worktreeId } = open
  const file = openFileOf(state, fileId)
  // A store without the tab slice draws no tab, as today's optional create does.
  if (!file || !state.createUnifiedTab) {
    return null
  }
  const tabId = open.fixedTabId ?? createBrowserUuid()
  if (open.markdownDropReadScope) {
    setMarkdownDropTabScope(tabId, open.markdownDropReadScope)
  }
  const groupId = placementGroupId(state, worktreeId, open.groupId)
  const dirtyTabIds = open.isPreview ? keepDraftPreviewsBeforeOpen(state, worktreeId, groupId) : []
  const command: WindowLayoutCommand = {
    type: 'openEditorTab',
    tabId,
    fileId,
    contentType: open.contentType,
    ...editorTabContent(file, worktreeId, open.markdownDropReadScope),
    ...(groupId ? { groupId, ...newGroupSplitOf(state, worktreeId, groupId, tabId) } : {}),
    ...(open.index !== undefined ? { index: open.index } : {}),
    // Main stamps the tab's time (ledger L186); the frame draws it.
    ...(open.isPreview ? { preview: true } : {}),
    ...(dirtyTabIds.length > 0 ? { dirtyTabIds } : {})
  }
  let decided = false
  const decide = (decision: EditorPlacementDecision): void => {
    if (!decided) {
      decided = true
      if (decision === 'refused') {
        forgetMarkdownDropTabScope(tabId)
      }
      open.onDecision?.(decision)
    }
  }
  const settle = beginPendingTab(tabId, worktreeId, fileId, { kind: 'open', groupId }, () =>
    decide('unknown')
  )
  const show = (shownId: string): void => {
    if (!isPendingTab(tabId)) {
      return
    }
    // A throwing selection must not leave the tab pending: its waiters would never run.
    try {
      selectDrawnEditorTab(state, worktreeId, shownId, open.selection)
    } finally {
      settle(shownId)
    }
  }
  // A tab main already shows under this id is a repeat open: only main's reply names the tab it kept.
  const frameShowsTab = (): boolean =>
    layoutFrameWorkspace(worktreeId)?.tabs.some((entry) => entry.id === tabId) === true
  const repeat = frameShowsTab()
  const sent = sendLayoutApply(state, worktreeId, command, {
    decided: decide,
    apply: (result) => show(result.tabId ?? tabId),
    ...(repeat ? {} : { framed: { shows: frameShowsTab, act: () => show(tabId) } }),
    asToday: () => {
      if (!isPendingTab(tabId)) {
        decide('unknown')
        return
      }
      let shownId: string | null = null
      try {
        shownId = open.drawHere(tabId)?.id ?? null
        decide(shownId ? 'accepted' : 'refused')
      } catch (error) {
        // A throwing draw may already have changed the store.
        decide('unknown')
        throw error
      } finally {
        settle(shownId)
      }
    },
    refused: () => settle(null)
  })
  if (!sent) {
    forgetMarkdownDropTabScope(tabId)
    settle(null)
    return null
  }
  return tabId
}

/** Selects the tab main's frame just drew, as today's create selects it; a new preview stays one. */
function selectDrawnEditorTab(
  state: AppState,
  worktreeId: string,
  tabId: string,
  selection: EditorTabSelection
): void {
  if (selection === 'none') {
    return
  }
  state.activateTab?.(tabId, {
    worktreeId,
    preservePreview: true,
    ...(selection === 'background' ? { recordFocus: false } : {})
  })
}

/** Whether main's latest frame shows the tab with this record and view: a reopen sends nothing then. */
function frameHoldsEditorContent(
  tab: Pick<Tab, 'id' | 'entityId' | 'worktreeId'>,
  content: ReturnType<typeof editorTabContent>
): boolean {
  const workspace = layoutFrameWorkspace(tab.worktreeId)
  const shown = workspace?.tabs.find((entry) => entry.id === tab.id)
  if (!workspace || shown?.entityId !== tab.entityId) {
    return false
  }
  const record = content.file && editorTabFile(workspace, tab.entityId)
  return (
    (!content.view || sameJson(shown.editorView ?? null, publishEditorView(content.view))) &&
    (!content.file || (record !== undefined && sameJson(record, publishEditorFile(content.file))))
  )
}

/** An open the window answered with a tab it already shows: main takes its current record and view. */
export function sendReusedEditorTabToLayoutOwner(
  state: AppState,
  tab: Pick<Tab, 'id' | 'entityId' | 'worktreeId' | 'groupId' | 'contentType'>,
  scope?: MarkdownDropReadScope
): void {
  const file = openFileOf(state, tab.entityId)
  if (!file || !isEditorTabContentType(tab.contentType)) {
    return
  }
  const content = editorTabContent(
    file,
    tab.worktreeId,
    scope ?? markdownDropTabScope(tab.worktreeId, tab.id)
  )
  if ((!content.file && !content.view) || frameHoldsEditorContent(tab, content)) {
    return
  }
  const keep = (): void => {}
  sendLayoutApply(
    state,
    tab.worktreeId,
    {
      type: 'openEditorTab',
      tabId: tab.id,
      fileId: tab.entityId,
      contentType: tab.contentType,
      ...content,
      groupId: tab.groupId
    },
    { apply: keep, asToday: keep }
  )
}
