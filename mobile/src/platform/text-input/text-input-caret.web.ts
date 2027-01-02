import { useEffect, useEffectEvent, useLayoutEffect, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { copyTextInputStyles } from './text-input-content-height.web'

/** The drawn line the text at `offset` starts on, measured from the top of the text. */
function drawnLineAt(field: HTMLTextAreaElement, offset: number): { top: number; height: number } {
  const lineEnd = field.value.indexOf('\n', offset)
  const rest = document.createElement('span')
  // The rest of the line decides where its words wrap; an empty one still needs something to measure.
  rest.textContent = field.value.slice(offset, lineEnd === -1 ? undefined : lineEnd) || '\u200b'
  const copy = document.createElement('div')
  Object.assign(copy.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    visibility: 'hidden',
    boxSizing: 'border-box'
  })
  copy.append(field.value.slice(0, offset), rest)
  document.body.appendChild(copy)
  copyTextInputStyles(field, copy)
  const height = Number.parseFloat(getComputedStyle(copy).lineHeight)
  const text = rest.getClientRects()[0]
  // The rect is the glyphs' box, centred in its line.
  const top = text ? (text.top + text.bottom - height) / 2 - copy.getBoundingClientRect().top : 0
  copy.remove()
  return { top: Math.max(0, top), height }
}

/** Puts the caret at `offset`, with its line `top` below the view's top; null is a third of the way down. */
export function placeTextInputCaret(
  input: TextInputInstance | null,
  offset: number,
  { top, focus }: { top: number | null; focus: boolean }
): void {
  const field: unknown = input
  if (!(field instanceof HTMLTextAreaElement)) {
    return
  }
  field.setSelectionRange(offset, offset)
  if (focus) {
    field.focus({ preventScroll: true })
  }
  const line = drawnLineAt(field, offset)
  field.scrollTop = line.top - (top ?? (field.clientHeight - line.height) / 3)
}

/** Where the caret is: its offset, and how far below the view's top its line sits; null while out of sight. */
export function readTextInputCaret(
  input: TextInputInstance | null
): { offset: number; top: number | null } | null {
  const field: unknown = input
  if (!(field instanceof HTMLTextAreaElement)) {
    return null
  }
  const offset = field.selectionEnd
  const line = drawnLineAt(field, offset)
  const top = line.top - field.scrollTop
  // Scroll positions are rounded, so a line at the very edge can read a fraction past it.
  const inSight = top > -1 && top + line.height < field.clientHeight + 1
  return { offset, top: inSight ? top : null }
}

/** Keeps the caret's line in sight as the field shrinks under it for the keyboard, or its text wraps anew. */
export function useTextInputCaretInSight(input: RefObject<TextInputInstance | null>): void {
  useEffect(() => {
    const field: unknown = input.current
    if (!(field instanceof HTMLTextAreaElement)) {
      return
    }
    let { clientWidth: width, clientHeight: height } = field
    const observer = new ResizeObserver(() => {
      const wrappedAnew = field.clientWidth !== width
      const before = height
      width = field.clientWidth
      height = field.clientHeight
      if (document.activeElement !== field || (height >= before && !wrappedAnew)) {
        return
      }
      const line = drawnLineAt(field, field.selectionEnd)
      const below = line.top + line.height - field.scrollTop - height
      // A caret the reader had scrolled away from stays away.
      if (below > 0 && (wrappedAnew || line.top < field.scrollTop + before)) {
        field.scrollTop += below
      } else if (wrappedAnew && line.top < field.scrollTop) {
        field.scrollTop = line.top
      }
    })
    observer.observe(field)
    return () => observer.disconnect()
  }, [input])
}

/** A browser opens a text area with the caret before the words already in it; new words belong after them. */
export function useCaretAfterOpeningText(
  input: RefObject<TextInputInstance | null>,
  autoFocus: boolean | undefined
): void {
  const place = useEffectEvent(() => {
    const field: unknown = input.current
    if (autoFocus && field instanceof HTMLTextAreaElement) {
      field.setSelectionRange(field.value.length, field.value.length)
      field.scrollTop = field.scrollHeight
    }
  })
  useLayoutEffect(() => place(), [])
}
