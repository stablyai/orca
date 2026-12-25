import type React from 'react'
import {
  normalizeMultiLineTabReferencePaste,
  parseTabReferenceQuery
} from '../../../../shared/tab-reference/parsed-tab-reference'

type PasteController = {
  query: string
  inputRef: React.RefObject<HTMLInputElement | null>
  handleQueryChange: (value: string) => void
  emojiInput: { handleValueChange: (value: string, cursor?: number) => void }
}

/**
 * Route recognized tab references straight to `handleQueryChange` so emoji shortcode
 * replacement never alters literal paths (e.g. `filePath: /repo/ :smile:`).
 */
export function handlePaletteQueryValueChange(
  value: string,
  controller: PasteController,
  cancelPendingEnter: () => void
): void {
  cancelPendingEnter()
  if (parseTabReferenceQuery(value) !== null) {
    controller.handleQueryChange(value)
    return
  }
  controller.emojiInput.handleValueChange(value)
}

/**
 * Normalize multi-line copied tab references into single-line space-separated text on paste,
 * preserving cursor/selection replacement and bypassing emoji shortcode rewriting.
 */
export function handleTabReferencePalettePaste(
  event: React.ClipboardEvent<HTMLInputElement>,
  controller: PasteController,
  cancelPendingEnter: () => void
): void {
  const normalized = normalizeMultiLineTabReferencePaste(event.clipboardData.getData('text/plain'))
  if (!normalized) {
    return
  }
  event.preventDefault()
  const input = event.currentTarget
  const current = controller.query
  const start = input.selectionStart ?? current.length
  const end = input.selectionEnd ?? start
  const nextValue = `${current.slice(0, start)}${normalized}${current.slice(end)}`
  const nextCursor = start + normalized.length
  cancelPendingEnter()
  controller.handleQueryChange(nextValue)
  requestAnimationFrame(() => {
    if (controller.inputRef.current === input) {
      input.setSelectionRange(nextCursor, nextCursor)
    }
  })
}
