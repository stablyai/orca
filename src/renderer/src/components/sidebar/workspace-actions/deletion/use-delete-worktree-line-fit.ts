import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

/** An element's untransformed, fractional layout width. */
function layoutWidth(el: Element): number {
  return Number.parseFloat(getComputedStyle(el).width) || 0
}

/** The on-screen width of an element's text, even where its box clips it. */
function naturalWidth(el: HTMLElement): number {
  const range = document.createRange()
  range.selectNodeContents(el)
  return range.getBoundingClientRect().width
}
// size-3.5 chevron plus the trigger's gap-1.5.
const CHEVRON_ROOM_REM = 1.25

/** Measures whether the one-line summary fits its row, and how much room a chevron would take. */
export function useDeleteWorktreeLineFit(hasRow: boolean) {
  const [fit, setFit] = useState({ need: 0, room: 0, chevronRoom: 0, noteTooNarrow: false })
  const rowRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const noteRef = useRef<HTMLSpanElement>(null)
  // A long translation can clip the one fixed line; the full sentence then moves into the panel.
  // Measured against the plain line's room whatever form the line is in, so the result never
  // depends on whether the chevron is showing and the two forms can't flip back and forth.
  const measureClipped = useCallback(() => {
    const text = textRef.current
    const line = text?.parentElement
    const row = rowRef.current
    if (!text || !line || !row) {
      return
    }
    const note = noteRef.current
    // Fractional layout widths: whole pixels can round a hair of overflow into "fits", and rects
    // are scaled while the dialog's open animation runs, so divide the transform back out.
    const rowWidth = layoutWidth(row)
    const scale = row.getBoundingClientRect().width / rowWidth || 1
    // Gaps and padding are rem-based, so read them rather than assume 16px type.
    const gap = Number.parseFloat(getComputedStyle(line).columnGap) || 0
    const notePad = note ? Number.parseFloat(getComputedStyle(note).paddingLeft) || 0 : 0
    const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    const chevronRoom = CHEVRON_ROOM_REM * rootFont
    const need = (naturalWidth(text) + (note ? naturalWidth(note) : 0)) / scale + notePad
    let fixed = 0
    let items = 0
    for (const child of line.children) {
      if (getComputedStyle(child).position === 'absolute') {
        continue
      }
      items += 1
      if (child !== text && !child.contains(note)) {
        fixed += layoutWidth(child)
      }
    }
    // The note cancels its own gap with a negative margin.
    const gaps = (items - 1 - (note ? 1 : 0)) * gap
    const room = rowWidth - fixed - gaps
    // Squeezed below "· …", the note reads as noise; hide it (the panel still has it).
    const noteTooNarrow = note?.parentElement
      ? layoutWidth(note.parentElement) < 2 * rootFont
      : false
    setFit((current) =>
      current.need === need &&
      current.room === room &&
      current.chevronRoom === chevronRoom &&
      current.noteTooNarrow === noteTooNarrow
        ? current
        : { need, room, chevronRoom, noteTooNarrow }
    )
  }, [])
  // Text changes don't fire ResizeObserver, so remeasure after every render too.
  useLayoutEffect(measureClipped)
  useEffect(() => {
    const row = rowRef.current
    if (!row || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measureClipped)
    observer.observe(row)
    // A font load or font setting change alters text width without resizing the row.
    document.fonts?.addEventListener('loadingdone', measureClipped)
    const fontSetting = new MutationObserver(measureClipped)
    fontSetting.observe(document.documentElement, { attributeFilter: ['style'] })
    return () => {
      observer.disconnect()
      fontSetting.disconnect()
      document.fonts?.removeEventListener('loadingdone', measureClipped)
    }
  }, [hasRow, measureClipped])
  return { rowRef, textRef, noteRef, fit }
}
