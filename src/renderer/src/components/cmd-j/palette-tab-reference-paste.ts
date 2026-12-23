import type React from 'react'
import { normalizeMultiLineTabReferencePaste } from '../../../../shared/tab-reference/parsed-tab-reference'

type PasteController = {
  query: string
  inputRef: React.RefObject<HTMLInputElement | null>
  emojiInput: { handleValueChange: (value: string, cursor?: number) => void }
}

/**
 * Normalize multi-line copied tab references into single-line space-separated text on paste,
 * preserving cursor/selection replacement and leaving all other pastes on the native path.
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
  controller.emojiInput.handleValueChange(nextValue, nextCursor)
  requestAnimationFrame(() => {
    if (controller.inputRef.current === input) {
      input.setSelectionRange(nextCursor, nextCursor)
    }
  })
}
