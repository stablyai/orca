type Caret = [start: number, end: number]

// The edit box that had the focus when its card was torn down; the rebuilt card takes it back.
let interrupted: { editKey: string; caret: Caret } | null = null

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
    if (focused) {
      interrupted = { editKey, caret: [textarea.selectionStart, textarea.selectionEnd] }
    }
  }
}

export function takeInterruptedNoteEditCaret(editKey: string): Caret | null {
  if (interrupted?.editKey !== editKey) {
    return null
  }
  const { caret } = interrupted
  interrupted = null
  return caret
}
