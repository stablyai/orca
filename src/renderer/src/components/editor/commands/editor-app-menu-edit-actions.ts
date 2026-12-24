import { useEffect } from 'react'
import type { Editor } from '@tiptap/react'
import type { editor } from 'monaco-editor'
import {
  APP_MENU_SELECTION_ACTION_EVENT,
  type AppMenuSelectionAction
} from '@/lib/app-commands/app-menu-selection-actions'
import { installMonacoDiffHistoryBindings } from './editor-navigation-shortcuts'

const MONACO_EDIT_COMMANDS: Partial<Record<AppMenuSelectionAction, string>> = {
  'select-all': 'editor.action.selectAll',
  undo: 'undo',
  redo: 'redo'
}

type MonacoEditTarget = Pick<editor.ICodeEditor, 'hasTextFocus' | 'trigger'>

export function installMonacoAppMenuEditActions(editorInstance: MonacoEditTarget): () => void {
  const onAction = (event: Event): void => {
    if (event.defaultPrevented || !editorInstance.hasTextFocus()) {
      return
    }
    const action = (event as CustomEvent<AppMenuSelectionAction>).detail
    const commandId = MONACO_EDIT_COMMANDS[action]
    if (!commandId) {
      return
    }
    event.preventDefault()
    editorInstance.trigger('app-menu', commandId, null)
  }
  window.addEventListener(APP_MENU_SELECTION_ACTION_EVENT, onAction)
  return () => window.removeEventListener(APP_MENU_SELECTION_ACTION_EVENT, onAction)
}

export function installMonacoDiffAppMenuEditActions(diffEditor: {
  getOriginalEditor: () => MonacoEditTarget
  getModifiedEditor: () => MonacoEditTarget
}): () => void {
  const cleanupOriginal = installMonacoAppMenuEditActions(diffEditor.getOriginalEditor())
  const cleanupModified = installMonacoAppMenuEditActions(diffEditor.getModifiedEditor())
  return () => {
    cleanupOriginal()
    cleanupModified()
  }
}

export function installMonacoDiffBindings(diffEditor: editor.IStandaloneDiffEditor): () => void {
  const cleanupHistory = installMonacoDiffHistoryBindings(diffEditor)
  const cleanupEditActions = installMonacoDiffAppMenuEditActions(diffEditor)
  let disposed = false
  return () => {
    if (disposed) {
      return
    }
    disposed = true
    cleanupEditActions()
    cleanupHistory()
  }
}

export function installRichMarkdownAppMenuEditActions(
  editorInstance: Pick<Editor, 'isDestroyed' | 'isEditable' | 'view' | 'commands'>
): () => void {
  const onAction = (event: Event): void => {
    if (event.defaultPrevented || editorInstance.isDestroyed) {
      return
    }
    const active = document.activeElement
    if (!(active instanceof Node) || !editorInstance.view.dom.contains(active)) {
      return
    }
    const action = (event as CustomEvent<AppMenuSelectionAction>).detail
    if (action === 'select-all') {
      event.preventDefault()
      editorInstance.commands.selectAll()
    } else if (action === 'undo') {
      if (!editorInstance.isEditable) {
        return
      }
      event.preventDefault()
      editorInstance.commands.undo()
    } else if (action === 'redo') {
      if (!editorInstance.isEditable) {
        return
      }
      event.preventDefault()
      editorInstance.commands.redo()
    }
  }
  window.addEventListener(APP_MENU_SELECTION_ACTION_EVENT, onAction)
  return () => window.removeEventListener(APP_MENU_SELECTION_ACTION_EVENT, onAction)
}

export function useRichMarkdownAppMenuEditActions(editorInstance: Editor | null): void {
  useEffect(() => {
    if (!editorInstance) {
      return
    }
    return installRichMarkdownAppMenuEditActions(editorInstance)
  }, [editorInstance])
}
