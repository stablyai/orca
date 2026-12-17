import { useAppStore } from '@/store/index'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import { isLastEditorBufferView } from '@/store/slices/editor/buffers/editor-buffer-views'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { editorContentIsReferenced } from '@/store/slices/editor/tabs/workspace-editor-files'
import {
  guardPinnedTabClose,
  resolvePinnedTabLabel
} from '@/store/slices/tabs/closing/pinned-tab-close-guard'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { hasPendingEditorBufferChange } from '../save/flush/editor-pending-flush'
import { discardEditorFileChangesAndClose } from '../save/flush/discard-editor-file-changes'

/** `:q`/`ZQ` quit, `:wq` always writes, `:x`/`ZZ` writes only when modified. */
export type VimQuitKind = 'quit' | 'write-quit' | 'exit'

/** The open-file view an editor shows, and the tab hosting it when the surface knows it. */
export type VimQuitView = { fileId: string; viewId?: string }

/** Vim's own wording, as monaco-vim's built-in messages are; `null` means "not an editor command". */
export type VimQuitResult = { message: string | null } | null

const NO_WRITE_SINCE_LAST_CHANGE = 'E37: No write since last change (add ! to override)'
const NOT_CLOSABLE: VimQuitResult = { message: null }

type AppState = ReturnType<typeof useAppStore.getState>

/** Resolve only the tab that hosts this exact view, so a quit never closes another pane's tab. */
function findVimQuitTab(
  state: Pick<AppState, 'openFiles' | 'unifiedTabsByWorktree'>,
  view: VimQuitView
): Tab | null {
  const worktreeId = state.openFiles.find((file) => file.id === view.fileId)?.worktreeId
  const tabs = (worktreeId && state.unifiedTabsByWorktree[worktreeId]) || []
  const viewId = view.viewId ?? view.fileId
  const byId = tabs.find((tab) => tab.id === viewId)
  if (byId) {
    return byId.entityId === view.fileId && isEditorTabContentType(byId.contentType) ? byId : null
  }
  // Without a tab id (legacy panels), accept only an unambiguous owner.
  if (viewId !== view.fileId) {
    return null
  }
  const owners = tabs.filter(
    (tab) => tab.entityId === view.fileId && isEditorTabContentType(tab.contentType)
  )
  return owners.length === 1 ? owners[0] : null
}

/** Unsaved edits that closing this tab would lose: other tabs or views of the buffer keep them alive. */
function closingLosesEdits(state: AppState, fileId: string, tabId: string): boolean {
  return (
    !editorContentIsReferenced(state, fileId, tabId) &&
    (needsSavePromptOnClose(state, fileId) ||
      (isLastEditorBufferView(state, fileId) && hasPendingEditorBufferChange(state, fileId)))
  )
}

function isModified(state: AppState, fileId: string): boolean {
  return (
    state.openFiles.some((file) => file.id === fileId && file.isDirty === true) ||
    hasPendingEditorBufferChange(state, fileId)
  )
}

/**
 * Run a Vim quit command for one editor view. Returns a status-row message, or null when the
 * command finished or the save path already reported its own failure. A view that is not a
 * closable tab answers like an unknown command, so Vim users see the familiar refusal.
 */
export async function runVimQuit(
  view: VimQuitView,
  kind: VimQuitKind,
  force: boolean,
  save: () => Promise<boolean>
): Promise<VimQuitResult> {
  if (!findVimQuitTab(useAppStore.getState(), view)) {
    return NOT_CLOSABLE
  }
  if (
    kind === 'write-quit' ||
    (kind === 'exit' && isModified(useAppStore.getState(), view.fileId))
  ) {
    // A refused or failed save keeps the view open; the save path shows why.
    if (!(await save())) {
      return null
    }
  }
  // The save awaited above can outlive the tab, or a rename can move it; act on the live one.
  const state = useAppStore.getState()
  const tab = findVimQuitTab(state, view)
  if (!tab) {
    return null
  }
  if (closingLosesEdits(state, view.fileId, tab.id)) {
    if (!force) {
      return { message: NO_WRITE_SINCE_LAST_CHANGE }
    }
    // Same path as the unsaved-changes dialog's "Don't Save", behind the pin prompt the close path shows first.
    guardPinnedTabClose({
      isPinned: tab.isPinned === true,
      tabLabel: resolvePinnedTabLabel(state, tab.worktreeId, tab.id),
      onClose: () => {
        // A tab opened while the pin prompt was up can share this buffer; it keeps the edits.
        const live = useAppStore.getState()
        if (editorContentIsReferenced(live, view.fileId, tab.id)) {
          live.closeUnifiedTab(tab.id)
          return
        }
        void discardEditorFileChangesAndClose(view.fileId, tab.id)
      }
    })
    return null
  }
  // A clean view takes the ordinary close path: pinned-tab guard, focus, and empty-workspace handling.
  dispatchWorkspaceTabCommand({
    type: 'close',
    target: { kind: 'tab', worktreeId: tab.worktreeId, tabId: tab.id }
  })
  return null
}
