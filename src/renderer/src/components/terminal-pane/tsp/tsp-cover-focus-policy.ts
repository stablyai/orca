// Keyboard focus stays in xterm while a TSP cover is up (the program reads raw keys); the cover only lends the pointer.
import { useEffect, type RefObject } from 'react'
import type { Terminal } from '@xterm/xterm'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { firesNativePasteEvent } from '../clipboard/terminal-clipboard-event-paste'

type FocusTerminal = Pick<Terminal, 'focus' | 'input' | 'textarea'>

const INTERACTIVE_SELECTOR =
  'button, a[href], [role="button"], [role="option"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"], [role="slider"], [data-tsp-interactive]'
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn'])

/** A text field inside a TSP cover (a `doc` being edited, a comment note): its keys and pastes are its own, not the PTY's. */
export function isTspCoverTextField(target: EventTarget | null): boolean {
  return (
    isEditableTarget(target) && target instanceof Element && !!target.closest('[data-tsp-cover]')
  )
}

/** True when a press here may start a text selection the user wants to copy. */
export function isTspSelectableTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || target.closest(INTERACTIVE_SELECTOR)) {
    return false
  }
  const view = target.ownerDocument.defaultView
  if (view && view.getComputedStyle(target).userSelect === 'none') {
    return false
  }
  for (const child of target.childNodes) {
    if (child.nodeType === child.TEXT_NODE && child.textContent?.trim()) {
      return true
    }
  }
  return false
}

export function isCopyChord(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>,
  isMac: boolean
): boolean {
  const isC = event.code === 'KeyC' || event.key.toLowerCase() === 'c'
  if (event.altKey) {
    return false
  }
  if (isMac) {
    return isC && event.metaKey && !event.ctrlKey
  }
  return (isC && event.ctrlKey && !event.metaKey) || (event.ctrlKey && event.key === 'Insert')
}

function selectionInside(root: Element): Selection | null {
  const selection = root.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed || !selection.anchorNode) {
    return null
  }
  return root.contains(selection.anchorNode) ? selection : null
}

/** Replays a key that landed outside xterm (focus fell to the page after a text selection) into it; false when nothing there consumed it. */
function forwardKeyToTerminal(event: KeyboardEvent, terminal: FocusTerminal): boolean {
  terminal.focus()
  const plainChar =
    event.key.length === 1 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.isComposing
  if (plainChar) {
    terminal.input(event.key, true)
    return true
  }
  const textarea = terminal.textarea
  if (!textarea) {
    return false
  }
  const forwarded = new KeyboardEvent('keydown', {
    key: event.key,
    code: event.code,
    location: event.location,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
    repeat: event.repeat,
    bubbles: true,
    cancelable: true
  })
  // xterm's key tables still read the legacy keyCode, which KeyboardEventInit cannot set.
  Object.defineProperty(forwarded, 'keyCode', { value: event.keyCode })
  Object.defineProperty(forwarded, 'which', { value: event.which })
  return !textarea.dispatchEvent(forwarded)
}

/**
 * Pointer presses on non-text areas keep or return focus to xterm; presses on text may select it,
 * and the first non-copy key afterwards goes back to xterm.
 */
export function useTspCoverFocusPolicy(
  coverRef: RefObject<HTMLElement | null>,
  terminal: FocusTerminal,
  isMac: boolean
): void {
  useEffect(() => {
    const cover = coverRef.current
    if (!cover) {
      return
    }
    const ownerDocument = cover.ownerDocument
    // Chromium has settled the drag/word selection by the time mouseup reaches the document.
    const onSelectionMouseUp = (): void => {
      if (!selectionInside(cover)) {
        terminal.focus()
      }
    }
    const onMouseDown = (event: MouseEvent): void => {
      if (event.button !== 0 || event.defaultPrevented || isEditableTarget(event.target)) {
        return
      }
      if (isTspSelectableTextTarget(event.target)) {
        ownerDocument.addEventListener('mouseup', onSelectionMouseUp, { once: true })
        return
      }
      event.preventDefault()
      terminal.focus()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const active = ownerDocument.activeElement
      if (active === terminal.textarea || event.defaultPrevented || MODIFIER_KEYS.has(event.key)) {
        return
      }
      const focusInCover = active instanceof Element && cover.contains(active)
      const focusOnPage = !active || active === ownerDocument.body
      if (isEditableTarget(active) || !(focusInCover || (focusOnPage && selectionInside(cover)))) {
        return
      }
      if (isCopyChord(event, isMac) && selectionInside(cover)) {
        return
      }
      event.stopPropagation()
      ownerDocument.getSelection()?.removeAllRanges()
      const consumed = forwardKeyToTerminal(event, terminal)
      // A synthetic key cannot paste: an unhandled paste chord keeps its native paste, which now lands in xterm.
      if (consumed || !firesNativePasteEvent(event, isMac)) {
        event.preventDefault()
      }
    }
    cover.addEventListener('mousedown', onMouseDown)
    ownerDocument.addEventListener('keydown', onKeyDown, { capture: true })
    return () => {
      cover.removeEventListener('mousedown', onMouseDown)
      ownerDocument.removeEventListener('keydown', onKeyDown, { capture: true })
      ownerDocument.removeEventListener('mouseup', onSelectionMouseUp)
    }
  }, [coverRef, terminal, isMac])
}
