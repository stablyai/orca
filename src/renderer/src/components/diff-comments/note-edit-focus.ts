type Caret = [start: number, end: number]

// Edit boxes that had the focus when their card was torn down; the rebuilt card takes it back.
const interruptedCarets = new Map<string, Caret>()

// The note box used last in each diff, until something else in that diff is used.
const lastUsedBoxes = new WeakMap<HTMLElement, HTMLTextAreaElement>()
const boxesLeftInUse = new WeakSet<HTMLTextAreaElement>()
const NOTE_BOXES = '.orca-diff-comment-inline, .orca-diff-comment-card'

/** Pressing a tab takes the focus before the diff leaves, so its last box is remembered here. */
export function trackLastUsedNoteBox(diffNode: HTMLElement): void {
  diffNode.addEventListener('focusin', ({ target }) => {
    if (target instanceof HTMLTextAreaElement && target.closest(NOTE_BOXES)) {
      lastUsedBoxes.set(diffNode, target)
    } else {
      lastUsedBoxes.delete(diffNode)
    }
  })
}

/** Call when the diff leaves, before its boxes do. Returns whether a box with text was in use. */
export function leaveLastUsedNoteBox(diffNode: HTMLElement): boolean {
  const box = lastUsedBoxes.get(diffNode)
  if (!box?.isConnected || !box.value.trim()) {
    return false
  }
  boxesLeftInUse.add(box)
  return true
}

/** The box takes its caret back once it shows. An open dialog has kept the focus. */
export function leaveFocusToNoteBox(focusedWithin: HTMLElement): void {
  const active = document.activeElement
  if (active instanceof HTMLElement && focusedWithin.contains(active)) {
    active.blur()
  }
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
