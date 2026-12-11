import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { editor } from 'monaco-editor'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  getNavigationModelContext,
  registerNavigationModelContext
} from '@/lib/editor/navigation/monaco-code-navigation'
import {
  installEditorNavigationHistoryTracking,
  navigateEditorHistory
} from '@/lib/editor/navigation/monaco-navigation-history-controller'
import { useAppStore } from '@/store/index'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'

export function editorShortcutMatches(
  actionId: KeybindingActionId,
  event: KeyboardEvent | ReactKeyboardEvent
): boolean {
  return keybindingMatchesAction(
    actionId,
    event,
    getShortcutPlatform(),
    useAppStore.getState().keybindings
  )
}

export function installEditorSaveShortcut(target: HTMLElement, onSave: () => void): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat || !editorShortcutMatches('editor.save', event)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    onSave()
  }

  target.addEventListener('keydown', handleKeyDown, true)
  return () => target.removeEventListener('keydown', handleKeyDown, true)
}

export function installEditorFindShortcut(target: HTMLElement, onFind: () => void): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (!editorShortcutMatches('editor.find', event)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    // Why: matched repeats must stay consumed so Monaco cannot reopen or reset find.
    if (!event.repeat) {
      onFind()
    }
  }

  target.addEventListener('keydown', handleKeyDown, true)
  return () => target.removeEventListener('keydown', handleKeyDown, true)
}

type MonacoDiffNavigationEditor = {
  getContainerDomNode: () => HTMLElement
  goToDiff: (target: 'next' | 'previous') => void
}

export function installMonacoDiffChangeNavigationShortcut(
  editor: MonacoDiffNavigationEditor
): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    let direction: 'next' | 'previous' | null = null
    if (editorShortcutMatches('editor.nextChange', event)) {
      direction = 'next'
    } else if (editorShortcutMatches('editor.previousChange', event)) {
      direction = 'previous'
    }
    if (!direction) {
      return
    }
    // Capture before Monaco opens its built-in F7 accessible-review pane.
    event.preventDefault()
    event.stopPropagation()
    // Consume matched repeats but navigate once per press (matches find shortcut).
    if (!event.repeat) {
      editor.goToDiff(direction)
    }
  }

  const target = editor.getContainerDomNode()
  target.addEventListener('keydown', handleKeyDown, true)
  return () => target.removeEventListener('keydown', handleKeyDown, true)
}

export function installEditorAddReviewNoteShortcut(
  target: HTMLElement,
  onAddReviewNote: () => boolean
): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (!editorShortcutMatches('editor.addReviewNote', event)) {
      return
    }
    // Ignore held chords; mounted drafts consume repeats through installOpenDraftAddReviewNoteGuard.
    if (event.repeat) {
      return
    }
    // Leave the chord available to other bindings when this surface cannot open a composer.
    if (onAddReviewNote()) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  target.addEventListener('keydown', handleKeyDown, true)
  return () => target.removeEventListener('keydown', handleKeyDown, true)
}

/** Consume the chord and repeats within the composer subtree to prevent remounts without swallowing another pane’s shortcuts. */
export function installOpenDraftAddReviewNoteGuard(target: HTMLElement): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (!editorShortcutMatches('editor.addReviewNote', event)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  target.addEventListener('keydown', handleKeyDown, true)
  return () => target.removeEventListener('keydown', handleKeyDown, true)
}

type MonacoFindShortcutEditor = {
  getAction: (id: string) => { run: () => void | Promise<void> } | null
  getContainerDomNode: () => HTMLElement
}

export function installMonacoEditorFindShortcut(editor: MonacoFindShortcutEditor): () => void {
  return installEditorFindShortcut(editor.getContainerDomNode(), () => {
    void editor.getAction('actions.find')?.run()
  })
}

export function installEditorHistoryNavigationShortcut(
  target: HTMLElement,
  onNavigate: (direction: 'back' | 'forward') => boolean,
  canHandle?: () => boolean
): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (canHandle && !canHandle()) {
      return
    }
    let direction: 'back' | 'forward' | null = null
    if (editorShortcutMatches('editor.navigateBack', event)) {
      direction = 'back'
    } else if (editorShortcutMatches('editor.navigateForward', event)) {
      direction = 'forward'
    }
    if (!direction) {
      return
    }
    if (event.repeat) {
      return
    }
    if (onNavigate(direction)) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  target.addEventListener('keydown', handleKeyDown, true)
  return () => target.removeEventListener('keydown', handleKeyDown, true)
}

/** Wires Navigate Back / Forward keybindings and cursor history tracking for a Monaco editor. */
export function installMonacoEditorHistoryBindings(editorInstance: editor.ICodeEditor): () => void {
  const getContext = () => {
    const uri = editorInstance.getModel()?.uri.toString()
    return uri ? getNavigationModelContext(uri) : null
  }
  const cleanupShortcut = installEditorHistoryNavigationShortcut(
    editorInstance.getContainerDomNode(),
    (direction) => navigateEditorHistory(direction, editorInstance, getContext()),
    () => editorInstance.hasTextFocus()
  )
  const cleanupTracking = installEditorNavigationHistoryTracking(editorInstance, getContext)
  return () => {
    cleanupShortcut()
    cleanupTracking()
  }
}

/** Wires Navigate Back / Forward keybindings and cursor history tracking for both panes of a diff editor. */
export function installMonacoDiffHistoryBindings(
  diffEditor: editor.IStandaloneDiffEditor
): () => void {
  const cleanupOriginal = installMonacoEditorHistoryBindings(diffEditor.getOriginalEditor())
  const cleanupModified = installMonacoEditorHistoryBindings(diffEditor.getModifiedEditor())
  let disposed = false
  return () => {
    if (disposed) {
      return
    }
    disposed = true
    cleanupOriginal()
    cleanupModified()
  }
}

/** Keeps navigation model context registered across model swaps on both panes of a diff editor. */
export function registerDiffNavigationContexts(
  diffEditor: editor.IStandaloneDiffEditor,
  base: { worktreeId: string; filePath: string; relativePath: string }
): () => void {
  const bindPane = (pane: editor.ICodeEditor, diffSide: 'original' | 'modified'): (() => void) => {
    const registerCurrent = (): (() => void) => {
      const model = pane.getModel()
      return model
        ? registerNavigationModelContext(model.uri.toString(), {
            ...base,
            mode: 'diff',
            diffSide
          })
        : () => {}
    }
    let unregister = registerCurrent()
    const sub = pane.onDidChangeModel(() => {
      unregister()
      unregister = registerCurrent()
    })
    return () => {
      sub.dispose()
      unregister()
    }
  }
  const cleanupOriginal = bindPane(diffEditor.getOriginalEditor(), 'original')
  const cleanupModified = bindPane(diffEditor.getModifiedEditor(), 'modified')
  return () => {
    cleanupOriginal()
    cleanupModified()
  }
}
