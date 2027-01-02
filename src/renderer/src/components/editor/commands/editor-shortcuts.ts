import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store/index'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { KeybindingActionId } from '#shared/keybindings/types'

export {
  installMonacoDiffHistoryBindings,
  installMonacoEditorHistoryBindings,
  registerDiffNavigationContexts
} from './editor-navigation-shortcuts'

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

function installEditorFindShortcut(target: HTMLElement, onFind: () => void): () => void {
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

type MonacoDiffNavigationTarget = {
  getContainerDomNode: () => HTMLElement
  navigate: (target: 'next' | 'previous') => void
  /** Hop to the adjacent changed file, skipping this file's remaining hunks. */
  navigateFile: (target: 'next' | 'previous') => void
}

export function installMonacoDiffChangeNavigationShortcut(
  target: MonacoDiffNavigationTarget
): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    let direction: 'next' | 'previous' | null = null
    let isFileHop = false
    if (editorShortcutMatches('editor.nextChange', event)) {
      direction = 'next'
    } else if (editorShortcutMatches('editor.previousChange', event)) {
      direction = 'previous'
    } else if (editorShortcutMatches('editor.nextChangedFile', event)) {
      direction = 'next'
      isFileHop = true
    } else if (editorShortcutMatches('editor.previousChangedFile', event)) {
      direction = 'previous'
      isFileHop = true
    }
    if (!direction) {
      return
    }
    // Capture before Monaco opens its built-in F7 accessible-review pane.
    event.preventDefault()
    event.stopPropagation()
    // Consume matched repeats but navigate once per press (matches find shortcut).
    if (!event.repeat) {
      if (isFileHop) {
        target.navigateFile(direction)
      } else {
        target.navigate(direction)
      }
    }
  }

  const containerNode = target.getContainerDomNode()
  containerNode.addEventListener('keydown', handleKeyDown, true)
  return () => containerNode.removeEventListener('keydown', handleKeyDown, true)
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

/** Honor an explicit Replace binding in writable source editors without changing Monaco defaults. */
export function installMonacoEditorReplaceShortcut(
  editor: MonacoFindShortcutEditor,
  canReplace: () => boolean
): () => void {
  const target = editor.getContainerDomNode()
  const handleKeyDown = (event: KeyboardEvent): void => {
    const overrides = useAppStore.getState().keybindings
    if (
      event.defaultPrevented ||
      event.isComposing ||
      !canReplace() ||
      overrides['editor.replace'] === undefined
    ) {
      return
    }
    const platform = getShortcutPlatform()
    const matches = keybindingMatchesAction('editor.replace', event, platform, overrides)
    // Once the user changes Replace, its old native shortcut should no longer open the widget.
    if (!matches && !keybindingMatchesAction('editor.replace', event, platform)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (matches && !event.repeat) {
      void editor.getAction('editor.action.startFindReplaceAction')?.run()
    }
  }
  target.addEventListener('keydown', handleKeyDown, true)
  return () => target.removeEventListener('keydown', handleKeyDown, true)
}
