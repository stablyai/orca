import { useRef } from 'react'

/** The draft a send delivers, read from the field so an IME edit that fired no input still counts. */
export function useSendableFieldDraft(
  shown: string,
  draft: string,
  onChangeText: (text: string) => void
) {
  const lastDraft = useRef(draft)
  return {
    change: (next: string): void => {
      lastDraft.current = next
      onChangeText(next)
    },
    /** What the field shows, or null when that is blank and nothing is attached. */
    sendable: (node: unknown, attachments: number): string | null => {
      let text = draft
      if (
        typeof HTMLTextAreaElement !== 'undefined' &&
        node instanceof HTMLTextAreaElement &&
        node.value !== shown
      ) {
        lastDraft.current = draft
        // Fold the field in through the typing path; its change handler runs synchronously.
        node.dispatchEvent(new Event('input', { bubbles: true }))
        text = lastDraft.current
      }
      return text.trim() === '' && attachments === 0 ? null : text
    }
  }
}
