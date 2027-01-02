import { typingFocusTarget } from '@/components/languages/focus-return'
import { EDITOR_PARK_SCOPE_ATTR } from './active-diff-comment-drafts'

type Caret = [start: number, end: number]

// Edit boxes that had the focus when their card was torn down; the rebuilt card takes it back.
const interruptedCarets = new Map<string, Caret>()

type TrackedDocument = {
  /** The note box used last, until something else in the document is used. */
  lastBox: HTMLTextAreaElement | null
  /** Somebody clicked or typed in it since it came on screen. */
  touched: boolean
}
const documents = new WeakMap<Element, TrackedDocument>()
const boxesLeftInUse = new WeakSet<HTMLTextAreaElement>()
const editKeysByBox = new WeakMap<Element, string>()

const NOTES = '.orca-diff-comment-inline, .orca-diff-comment-card'

/** Pressing a tab takes the focus before the document leaves, so its last box is remembered here. */
export function trackLastUsedNoteBox(documentNode: HTMLElement): void {
  const tracked: TrackedDocument = { lastBox: null, touched: false }
  documents.set(documentNode, tracked)
  documentNode.addEventListener('focusin', ({ target }) => {
    tracked.lastBox = target instanceof HTMLTextAreaElement && target.closest(NOTES) ? target : null
  })
  const touch = (): void => {
    tracked.touched = true
  }
  documentNode.addEventListener('pointerdown', touch, true)
  documentNode.addEventListener(
    'keydown',
    // The keys that opened the tab can still be down.
    ({ key, repeat }) => {
      if (!repeat && !['Alt', 'Control', 'Meta', 'Shift'].includes(key)) {
        touch()
      }
    },
    true
  )
}

/** Call when the document leaves, before its boxes do. Returns whether a box with text was in use. */
export function leaveLastUsedNoteBox(documentNode: HTMLElement): boolean {
  const tracked = documents.get(documentNode)
  const box = tracked?.lastBox
  if (tracked?.touched) {
    // A box that stayed out of view still waits with an older caret; the document was used after it.
    for (const waiting of documentNode.querySelectorAll('textarea')) {
      const editKey = editKeysByBox.get(waiting)
      if (waiting !== box && editKey !== undefined) {
        interruptedCarets.delete(editKey)
      }
    }
  }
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
  editKeysByBox.set(textarea, editKey)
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

/** Call when the user goes to a place in a document, before its notes are built: the keyboard belongs there. */
export function dropInterruptedNoteEditCarets(editKeys: Iterable<string>): void {
  for (const editKey of editKeys) {
    interruptedCarets.delete(editKey)
  }
}

function closestTrackedDocument(node: Element | null): [Element, TrackedDocument] | null {
  for (let element = node; element; element = element.parentElement) {
    const tracked = documents.get(element)
    if (tracked) {
      return [element, tracked]
    }
  }
  return null
}

/** Going to a place in a document is use of it, like a click there. */
export function markDocumentTouched(node: Element): void {
  const found = closestTrackedDocument(node)
  if (found) {
    found[1].touched = true
  }
}

/** A box that comes back must not pull the focus from what the user is using now. A document it is in doesn't
 *  count until it is touched: that took the focus because the box was not there yet. */
export function mayTakeFocusBack(textarea: HTMLTextAreaElement): boolean {
  const active = document.activeElement
  const found = closestTrackedDocument(active)
  if (found) {
    return found[0].contains(textarea) && !found[1].touched
  }
  // The tab pressed to come back can hold the focus; a button beside the document was chosen after that.
  const scope = textarea.closest(`[${EDITOR_PARK_SCOPE_ATTR}]`)
  return !typingFocusTarget() && !scope?.contains(active)
}

/** A saved note can also come back by scrolling, so outside its document only its own tab gives the focus up. */
export function mayCardTakeFocusBack(textarea: HTMLTextAreaElement): boolean {
  const active = document.activeElement
  if (closestTrackedDocument(active)) {
    return mayTakeFocusBack(textarea)
  }
  const viewId = textarea
    .closest(`[${EDITOR_PARK_SCOPE_ATTR}]`)
    ?.getAttribute(EDITOR_PARK_SCOPE_ATTR)
  return (
    active === document.body || (viewId != null && active?.getAttribute('data-tab-id') === viewId)
  )
}
