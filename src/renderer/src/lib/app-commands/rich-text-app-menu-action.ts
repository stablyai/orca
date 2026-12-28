import type { TiptapEditorHTMLElement } from '@tiptap/core'
import type { AppMenuSelectionAction } from './app-menu-selection-actions'

/** Rich text editors keep their own undo history, which the native command cannot reach. */
export function runFocusedRichTextMenuAction(action: AppMenuSelectionAction): boolean {
  const element = document.activeElement?.closest<TiptapEditorHTMLElement>('.tiptap')
  const editor = element?.editor
  // A text field inside the editor keeps native undo.
  if (action === 'copy' || !editor?.isEditable || element !== document.activeElement) {
    return false
  }
  if (action === 'select-all') {
    return editor.commands.selectAll()
  }
  editor.commands[action]()
  return true
}
