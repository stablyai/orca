type Caret = [start: number, end: number]

// Edit boxes that had the focus when their card was torn down; the rebuilt card takes it back.
const interruptedCarets = new Map<string, Caret>()

// The note box used last in each diff, until something else in that diff is used.
const lastUsedBoxes = new WeakMap<HTMLElement, HTMLTextAreaElement>()
const boxesLeftInUse = new WeakSet<HTMLTextAreaElement>()

/** Pressing a tab takes the focus before the diff leaves, so its last box is remembered here. */
export function trackLastUsedNoteBox(diffNode: HTMLElement): void {
  diffNode.addEventListener('focusin', ({ target }) => {
    if (target instanceof HTMLTextAreaElement && target.closest('.orca-diff-comment-inline')) {
      lastUsedBoxes.set(diffNode, target)
    } else {
      lastUsedBoxes.delete(diffNode)
    }
  })
}

/** The note box in use in this diff, if it has text. */
export function lastUsedNoteBox(diffNode: HTMLElement): HTMLTextAreaElement | null {
  const box = lastUsedBoxes.get(diffNode)
  return box?.isConnected && box.value.trim() ? box : null
}

/** Call when the diff leaves, before its boxes do. Returns whether a box with text was in use. */
export function leaveLastUsedNoteBox(diffNode: HTMLElement): boolean {
  const box = lastUsedNoteBox(diffNode)
  if (!box) {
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
