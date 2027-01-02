import { useCallback, useEffect } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { BROWSER_KEYBOARD_PROXY_SELECTOR } from '@/lib/text-input/focus/editable-target'
import { isEditableKeyboardTarget } from '../../host-guest/input/browser-keyboard'
import { useGuestEscape } from '../../host-guest/input/use-guest-escape'
import { interceptAnnotateEscape } from '../palette/annotate-escape-interceptor'
import {
  annotateEditOwner,
  eventTargetInAnnotateEscapeOverlay,
  keyEventBelongsToOtherAnnotatePage
} from '../palette/annotate-esc-ownership'
import { layoutLetterFromKeyEvent } from '#shared/keybindings/layout-letter'

export type PendingText = { x: number; y: number; initial: string }

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || target.matches(BROWSER_KEYBOARD_PROXY_SELECTOR)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable
}

type MarkupKeyboardParams = {
  pendingText: PendingText | null
  setPendingText: (value: PendingText | null) => void
  undo: () => void
  redo: () => void
  onCancel: () => void
  /** The page this drawing belongs to; Undo/Redo and Esc act only for keys that resolve to it. */
  ownerPageId?: string
}

// Escape dismisses pending text before exiting; undo/redo follow platform shortcuts.
export function useMarkupKeyboardShortcuts(params: MarkupKeyboardParams): void {
  const { pendingText, setPendingText, undo, redo, onCancel, ownerPageId } = params
  const exitOnGuestEscape = useCallback(() => {
    if (pendingText) {
      setPendingText(null)
      return
    }
    if (ownerPageId && interceptAnnotateEscape(ownerPageId)) {
      return
    }
    onCancel()
  }, [onCancel, ownerPageId, pendingText, setPendingText])
  // Switching to Draw from a page-focused picker can leave native focus in the guest webview.
  useGuestEscape(ownerPageId ?? '', Boolean(ownerPageId), exitOnGuestEscape)

  useEffect(() => {
    const isMac = navigator.userAgent.includes('Mac')
    // Capture-phase app listener runs before a streamed page's keyboard proxy can forward Cmd/Ctrl+Z remotely.
    const onUndoRedoKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        isTypingTarget(event.target) ||
        (ownerPageId !== undefined && annotateEditOwner(event.target) !== ownerPageId)
      ) {
        return
      }
      const mod = isMac ? event.metaKey : event.ctrlKey
      const letter = layoutLetterFromKeyEvent(event)
      // Ctrl+Y is redo off macOS, like Orca's other editors.
      const redoing = letter === 'z' ? event.shiftKey : !isMac && letter === 'y' && !event.shiftKey
      if (mod && !event.altKey && (letter === 'z' || redoing)) {
        event.preventDefault()
        event.stopPropagation()
        if (redoing) {
          redo()
        } else {
          undo()
        }
      }
    }
    // Capture-phase app listener runs ahead of open hover tooltips (e.g. Done (Esc)) and the remote keyboard proxy.
    const onEscapeKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      // An IME composition ends on Esc; an open menu, popover, dialog or input keeps its own Esc.
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        (ownerPageId !== undefined &&
          keyEventBelongsToOtherAnnotatePage(event.target, ownerPageId)) ||
        eventTargetInAnnotateEscapeOverlay(event.target)
      ) {
        return
      }
      const inMarkupOverlay =
        event.target instanceof Element &&
        Boolean(event.target.closest('[data-orca-markup-overlay]'))
      if (isEditableKeyboardTarget(event.target) && !(pendingText && inMarkupOverlay)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (pendingText) {
        setPendingText(null)
      } else if (!ownerPageId || !interceptAnnotateEscape(ownerPageId)) {
        onCancel()
      }
    }
    addAppKeyListener('keydown', onUndoRedoKeyDown)
    addAppKeyListener('keydown', onEscapeKeyDown)
    return () => {
      removeAppKeyListener('keydown', onUndoRedoKeyDown)
      removeAppKeyListener('keydown', onEscapeKeyDown)
    }
  }, [pendingText, setPendingText, undo, redo, onCancel, ownerPageId])
}
