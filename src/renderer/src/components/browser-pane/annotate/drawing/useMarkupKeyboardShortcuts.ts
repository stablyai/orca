import { useEffect } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { BROWSER_KEYBOARD_PROXY_SELECTOR } from '@/lib/text-input/focus/editable-target'
import {
  annotateLetterOwner,
  keyEventBelongsToOtherAnnotatePage
} from '../palette/annotate-esc-ownership'
import { browserGuestToolKeyFromEvent } from '../../../../../../shared/browser/element-grab/browser-grab-types'

export type PendingText = { x: number; y: number; initial: string }

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || target.matches(BROWSER_KEYBOARD_PROXY_SELECTOR)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable
}

export type MarkupKeyboardParams = {
  pendingText: PendingText | null
  setPendingText: (value: PendingText | null) => void
  undo: () => void
  redo: () => void
  onCancel: () => void
  /** The page this drawing belongs to; Esc from another page's pane or palette is left alone. */
  ownerPageId?: string
}

// Escape dismisses pending text before exiting; undo/redo follow platform shortcuts.
export function useMarkupKeyboardShortcuts(params: MarkupKeyboardParams): void {
  const { pendingText, setPendingText, undo, redo, onCancel, ownerPageId } = params
  useEffect(() => {
    const isMac = navigator.userAgent.includes('Mac')
    // Capture-phase app listener runs before a streamed page's keyboard proxy can forward Cmd/Ctrl+Z remotely.
    const onUndoRedoKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        isTypingTarget(event.target) ||
        // Undo edits the drawing, so it needs Draw's positive scope, not Esc's last-used-page fallback.
        (ownerPageId !== undefined && annotateLetterOwner(event.target) !== ownerPageId)
      ) {
        return
      }
      const mod = isMac ? event.metaKey : event.ctrlKey
      if (mod && !event.altKey && browserGuestToolKeyFromEvent(event) === 'z') {
        event.preventDefault()
        event.stopPropagation()
        if (event.shiftKey) {
          redo()
        } else {
          undo()
        }
      }
    }
    const onEscapeKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      // An IME composition ends on Esc; an open menu or popover (Draw's style or ⋯ menu) closes first.
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        (ownerPageId !== undefined &&
          keyEventBelongsToOtherAnnotatePage(event.target, ownerPageId)) ||
        (event.target instanceof Element &&
          event.target.closest(
            '[data-slot="dropdown-menu-content"], [data-slot="popover-content"]'
          ))
      ) {
        return
      }
      if (pendingText) {
        setPendingText(null)
      } else {
        onCancel()
      }
    }
    addAppKeyListener('keydown', onUndoRedoKeyDown)
    window.addEventListener('keydown', onEscapeKeyDown)
    return () => {
      removeAppKeyListener('keydown', onUndoRedoKeyDown)
      window.removeEventListener('keydown', onEscapeKeyDown)
    }
  }, [pendingText, setPendingText, undo, redo, onCancel, ownerPageId])
}
