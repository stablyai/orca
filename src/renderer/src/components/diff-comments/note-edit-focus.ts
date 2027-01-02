import { EDITOR_PARK_SCOPE_ATTR } from './active-diff-comment-drafts'

// Monaco diffs already use leaveLastUsedNoteBox when their view goes away.
function markdownEditor(box: HTMLTextAreaElement) {
  if (box.closest('.monaco-diff-editor')) {
    return null
  }
  return box.closest<HTMLElement>('.rich-markdown-editor-shell, [data-editor-monaco-surface]')
}

function paneOf(editor: HTMLElement) {
  return editor.closest(`[${EDITOR_PARK_SCOPE_ATTR}]`)?.getAttribute(EDITOR_PARK_SCOPE_ATTR) ?? ''
}

type Caret = [start: number, end: number]

// Edit boxes that had the focus when their card was torn down; the rebuilt card takes it back.
const interruptedCarets = new Map<string, { caret: Caret; pane?: string }>()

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

/** Call when the diff leaves, before its boxes do. Returns whether a box with text was in use. */
export function leaveLastUsedNoteBox(diffNode: HTMLElement): boolean {
  const box = lastUsedBoxes.get(diffNode)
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
  // Pressing a tab blurs the note before teardown. Only another field in this view replaces it.
  const view = markdownEditor(textarea)
  const pane = view ? paneOf(view) : undefined
  const onFocus = (event: FocusEvent): void => {
    focused = event.target === textarea
  }
  const onBlur = (): void => {
    // Removing a focused box also blurs it, and a window losing focus keeps its active element.
    queueMicrotask(() => {
      if (textarea.isConnected) {
        focused = document.activeElement === textarea
      }
    })
  }
  const target = view ?? textarea
  target.addEventListener('focusin', onFocus)
  if (!view) {
    textarea.addEventListener('blur', onBlur)
  }
  return () => {
    target.removeEventListener('focusin', onFocus)
    textarea.removeEventListener('blur', onBlur)
    if (focused || wasNoteBoxLeftInUse(textarea)) {
      interruptedCarets.set(editKey, {
        pane,
        caret: [textarea.selectionStart, textarea.selectionEnd]
      })
    }
  }
}

/** Only the returning pane should reopen its note column. */
export function hasInterruptedNoteEdit(editKey: string, pane: string) {
  const edit = interruptedCarets.get(editKey)
  return edit?.pane === pane || edit?.pane === ''
}

// The document can receive input before the returning note has a measured position.
export function cancelInterruptedNoteEditOnInput(root: HTMLElement, editKey: string) {
  const edit = interruptedCarets.get(editKey)
  const controller = new AbortController()
  const cancel = (): void => {
    if (interruptedCarets.get(editKey) === edit) {
      interruptedCarets.delete(editKey)
    }
    controller.abort()
  }
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    root.addEventListener(type, cancel, { capture: true, passive: true, signal: controller.signal })
  }
  return () => controller.abort()
}

export function takeInterruptedNoteEditCaret(
  editKey: string,
  box?: HTMLTextAreaElement
): Caret | null {
  const edit = interruptedCarets.get(editKey)
  if (!edit) {
    return null
  }
  const editor = box && markdownEditor(box)
  if (box && edit.pane !== (editor ? paneOf(editor) : undefined)) {
    return null
  }
  interruptedCarets.delete(editKey)
  if (!box || document.activeElement === document.body) {
    return edit.caret
  }
  // Only take focus back from this pane's tab or the document that just mounted.
  const active = document.activeElement
  const inDocument =
    editor?.contains(active) && active?.matches('.tiptap, .inputarea, .native-edit-context')
  const returningTab =
    editor?.classList.contains('rich-markdown-editor-shell') &&
    active?.getAttribute('data-tab-id') === edit.pane
  return inDocument || returningTab ? edit.caret : null
}
