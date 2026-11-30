import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import { useAppStore } from '../../../store/index'
import {
  ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT,
  type EditorRequestCmdSaveDetail
} from '../../editor/autosave/editor-autosave'
import { getEditorCmdSaveFileId } from '../../editor/save/commands/editor-cmd-save-target'
import { runAfterEditorFramesFlush } from '../../editor/save/flush/editor-pending-flush'
import { canToggleChangesModeForFile } from '../../editor/view-mode/editor-panel-file-mode'
import { isVirtualEditorFile } from '../../../store/slices/editor/tabs/editor-tab-content-type'
import {
  getOpenFileRevealOwner,
  revealInFileManager
} from '../../../lib/files/os-open/reveal-in-file-manager'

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
  // Save fallback for focus outside the editor; editor-local handlers own focused saves.
  if (!event.repeat && matchShortcut('editor.save')) {
    const target = event.target as HTMLElement | null
    const inEditor =
      target?.closest('.monaco-editor, [contenteditable]') !== null ||
      target?.closest('textarea:not(.xterm-helper-textarea), input') !== null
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
    if (file && canToggleChangesModeForFile(file)) {
      // Why: Monaco ignores defaultPrevented, so a chord like Mod+Z would also run its own command.
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        notifyTerminalCapture('editor.toggleChangesView')
        const nextMode = state.editorViewMode[file.id] === 'changes' ? 'edit' : 'changes'
        // Why: leaving a custom editor unmounts its frame, which may still hold debounced edits.
        runAfterEditorFramesFlush(state, [file.id], () =>
          state.setEditorViewMode(file.id, nextMode)
        )
      }
      return true
    }
  }
  // Why: keyboard path for the editor's Reveal in Finder/File Explorer menu item.
  if (matchShortcut('editor.revealInFileManager')) {
    const state = useAppStore.getState()
    const fileId = getEditorCmdSaveFileId(state, floatingWorkspaceFocused)
    const file = fileId ? state.openFiles.find((candidate) => candidate.id === fileId) : undefined
    // Why: virtual editor tabs use synthetic ids instead of on-disk paths.
    if (file && !isVirtualEditorFile(file)) {
      // Why: Monaco ignores defaultPrevented, so a held chord would also run its own command.
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        notifyTerminalCapture('editor.revealInFileManager')
        void revealInFileManager(file.filePath, getOpenFileRevealOwner(state, file))
      }
      return true
    }
  }
  return false
}
