type Caret = [start: number, end: number]

// Edit boxes that had the focus when their card was torn down; the rebuilt card takes it back.
const interruptedCarets = new Map<string, Caret>()

// What had the focus last in each diff; a menu or a tab elsewhere takes the focus, not the place.
const lastUsed = new WeakMap<HTMLElement, Element>()
const boxesLeftInUse = new WeakSet<HTMLTextAreaElement>()

export function trackLastUsed(diffNode: HTMLElement): void {
  diffNode.addEventListener('focusin', ({ target }) => {
    if (target instanceof Element) {
      lastUsed.set(diffNode, target)
    }
  })
}

export const findLastUsed = (diffNode: HTMLElement): Element | undefined => lastUsed.get(diffNode)

/** Call when the diff leaves, before its boxes do. Returns whether a box with text was in use. */
export function leaveLastUsedNoteBox(diffNode: HTMLElement): boolean {
  const box = findLastUsed(diffNode)
  const isNote = box instanceof HTMLTextAreaElement && box.closest('.orca-diff-comment-inline')
  if (!isNote || !box.isConnected || !box.value.trim()) {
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
