import type * as Monaco from 'monaco-editor'
import {
  APP_MENU_SELECTION_ACTION_EVENT,
  type AppMenuSelectionAction
} from '@/lib/app-commands/app-menu-selection-actions'

/** Monaco keeps its own selection and undo history, which the native commands cannot reach. */
export function installMonacoAppMenuActions(monaco: typeof Monaco): () => void {
  const onAppMenuSelectionAction = (event: Event): void => {
    const action = (event as CustomEvent<AppMenuSelectionAction>).detail
    const input = document.activeElement
    // Widget fields such as Find keep the native commands.
    if (action === 'copy' || !input?.matches('.inputarea, .native-edit-context')) {
      return
    }
    const editorNode = input.closest('.monaco-editor')
    const editor = monaco.editor
      .getEditors()
      .find((candidate) => candidate.getDomNode() === editorNode)
    if (!editor) {
      return
    }
    event.preventDefault()
    // An open menu can blur the page, and Monaco runs these only with text focus.
    editor.focus()
    editor.trigger('menu', action === 'select-all' ? 'editor.action.selectAll' : action, null)
  }
  window.addEventListener(APP_MENU_SELECTION_ACTION_EVENT, onAppMenuSelectionAction)
  return () => window.removeEventListener(APP_MENU_SELECTION_ACTION_EVENT, onAppMenuSelectionAction)
}
