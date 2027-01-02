import { typingFocusTarget } from '@/components/languages/focus-return'
import { EDITOR_PARK_SCOPE_ATTR } from './active-diff-comment-drafts'

type Caret = [start: number, end: number]

// Edit boxes that had the focus when their card was torn down; the rebuilt card takes it back.
const interruptedCarets = new Map<string, Caret>()

// The note box used last in each document, until something else in that document is used.
const lastUsedBoxes = new WeakMap<HTMLElement, HTMLTextAreaElement>()
const boxesLeftInUse = new WeakSet<HTMLTextAreaElement>()

const NOTES = '.orca-diff-comment-inline, .orca-diff-comment-card'

/** Pressing a tab takes the focus before the document leaves, so its last box is remembered here. */
export function trackLastUsedNoteBox(documentNode: HTMLElement): void {
  documentNode.addEventListener('focusin', ({ target }) => {
    if (target instanceof HTMLTextAreaElement && target.closest(NOTES)) {
      lastUsedBoxes.set(documentNode, target)
    } else {
      lastUsedBoxes.delete(documentNode)
    }
  })
}

/** Call when the document leaves, before its boxes do. Returns whether a box with text was in use. */
export function leaveLastUsedNoteBox(documentNode: HTMLElement): boolean {
  const box = lastUsedBoxes.get(documentNode)
  if (!box?.isConnected || !box.value.trim()) {
    return false
  }
  boxesLeftInUse.add(box)
  return true
}

export function wasNoteBoxLeftInUse(textarea: HTMLTextAreaElement): boolean {
  return boxesLeftInUse.has(textarea)
}

/** Returns the cleanup, which remembers the caret of a box that goes away while it is in use. */
export function trackNoteEditFocus(textarea: HTMLTextAreaElement, editKey: string): () => void {
  let focused = document.activeElement === textarea
  const onFocus = (): void => {
    focused = true
  }
  const onBlur = (): void => {
    // Removing a focused box also blurs it, and a window losing focus keeps its active element.
    queueMicrotask(() => {
      if (textarea.isConnected) {
        focused = document.activeElement === textarea
      }
    })
  }
  textarea.addEventListener('focus', onFocus)
  textarea.addEventListener('blur', onBlur)
  return () => {
    textarea.removeEventListener('focus', onFocus)
    textarea.removeEventListener('blur', onBlur)
    if (focused || wasNoteBoxLeftInUse(textarea)) {
      interruptedCarets.set(editKey, [textarea.selectionStart, textarea.selectionEnd])
    }
  }
}

export function takeInterruptedNoteEditCaret(editKey: string): Caret | null {
  const caret = interruptedCarets.get(editKey) ?? null
  interruptedCarets.delete(editKey)
  return caret
}

/** A box that comes back must not pull the focus from where the user is typing now. Its own document doesn't
 *  count: that took the focus because the box was not there yet. */
export function mayTakeFocusBack(textarea: HTMLTextAreaElement): boolean {
  const typingIn = typingFocusTarget()
  return !typingIn || textarea.closest(`[${EDITOR_PARK_SCOPE_ATTR}]`)?.contains(typingIn) === true
}
