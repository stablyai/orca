import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import { useAppStore } from '../../../store/index'
import {
  ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT,
  type EditorRequestCmdSaveDetail
} from '@/lib/editor/autosave/editor-autosave'
import { getEditorCmdSaveFileId } from '../../editor/save/commands/editor-cmd-save-target'
import { runAfterEditorFramesFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { canToggleChangesModeForFile } from '../../editor/view-mode/editor-panel-file-mode'
import { gitGraphScope } from '@/lib/source-control/graph/git-graph-tab'
import { openWorkspaceChanges } from '@/lib/source-control/workspace-changes-tab'
import { retirePendingEditorFocusRequest } from '../../editor/commands/pending-editor-focus-request'
import { fileHasGitBaseline } from '../../editor/view-mode/changes-mode-git-baseline'

type EditorShortcutContext = {
  event: KeyboardEvent
  floatingWorkspaceFocused: boolean
  matchShortcut: (actionId: KeybindingActionId) => boolean
  notifyTerminalCapture: (actionId: KeybindingActionId) => void
}

// Return false for unclaimed chords so remaining workspace shortcuts can handle them.
export function handleTerminalWorkspaceEditorShortcut({
  event,
  floatingWorkspaceFocused,
  matchShortcut,
  notifyTerminalCapture
}: EditorShortcutContext): boolean {
  if (!floatingWorkspaceFocused && matchShortcut('tab.viewAllChanges')) {
    const state = useAppStore.getState()
    if (state.activeWorktreeId && gitGraphScope(state.activeWorktreeId, state)) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        notifyTerminalCapture('tab.viewAllChanges')
        void openWorkspaceChanges(state.activeWorktreeId)
      }
      return true
    }
  }
  // Save fallback for focus outside the editor; editor-local handlers own focused saves.
  if (!event.repeat && matchShortcut('editor.save')) {
    const target = event.target as HTMLElement | null
    const inEditor =
      target?.closest('.monaco-editor, [contenteditable]') !== null ||
      // Find and filter fields of an editor have no save of their own.
      target?.closest(
        'textarea:not(.xterm-helper-textarea), input:not(.rich-markdown-search-input, .markdown-preview-search-input, [data-csv-editor] input)'
      ) !== null
    if (!inEditor) {
      const state = useAppStore.getState()
      const requestedFileId = getEditorCmdSaveFileId(state, floatingWorkspaceFocused)
      if (requestedFileId) {
        event.preventDefault()
        notifyTerminalCapture('editor.save')
        window.dispatchEvent(
          new CustomEvent<EditorRequestCmdSaveDetail>(ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT, {
            detail: { fileId: requestedFileId }
          })
        )
        return true
      }
    }
  }
  // Why: long/structured files need a discoverable unwrap path without Settings (#9974).
  if (!event.repeat && matchShortcut('editor.toggleWordWrap')) {
    const state = useAppStore.getState()
    if (state.activeTabType === 'editor' && state.activeFileId) {
      event.preventDefault()
      notifyTerminalCapture('editor.toggleWordWrap')
      // Why: diff surfaces use diffWordWrap; plain editors use editorWordWrap (#10086).
      const activeFile = state.openFiles.find((file) => file.id === state.activeFileId)
      if (activeFile?.mode === 'diff') {
        const wrapOn = state.settings?.diffWordWrap === true
        void state.updateSettings({ diffWordWrap: !wrapOn })
      } else {
        const wrapOn = state.settings?.editorWordWrap !== false
        void state.updateSettings({ editorWordWrap: !wrapOn })
      }
      return true
    }
  }
  // Why: keyboard path for the toolbar's Edit/Changes toggle (#11095).
  if (matchShortcut('editor.toggleChangesView')) {
    const state = useAppStore.getState()
    const fileId = getEditorCmdSaveFileId(state, floatingWorkspaceFocused)
    const file = fileId ? state.openFiles.find((candidate) => candidate.id === fileId) : undefined
    if (file && canToggleChangesModeForFile(file) && fileHasGitBaseline(state, file)) {
      // Why: Monaco ignores defaultPrevented, so a chord like Mod+Z would also run its own command.
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        notifyTerminalCapture('editor.toggleChangesView')
        const nextMode = state.editorViewMode[file.id] === 'changes' ? 'edit' : 'changes'
        // Why: leaving a custom editor unmounts its frame, which may still hold debounced edits.
        runAfterEditorFramesFlush(state, [file.id], () => {
          retirePendingEditorFocusRequest(file.id)
          state.setEditorViewMode(file.id, nextMode)
        })
      }
      return true
    }
  }
  return false
}
