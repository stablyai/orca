import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

export function mobileNativeChatRowId(key: string): string {
  return `chat-row:${key}`
}

export type CommittedChatRows = {
  rows: readonly NativeChatMessage[]
  keys: readonly string[]
  /** The first row drawn. */
  first: number
  rowKeys: { scope: string; current: (key: string) => string | undefined }
}

// All rows, not just the drawn window: a reader parked far up must not mistake an older row for the sent one.
// A refused message stays last in the chat, so it is never the newest one sent.
export function newestUserRow(cur: CommittedChatRows): string | null {
  for (let at = cur.rows.length - 1; at >= 0; at -= 1) {
    if (cur.rows[at]?.role === 'user' && !cur.rows[at].unsent) {
      return cur.keys[at] ?? null
    }
  }
  return null
}

export const userRowCount = (cur: CommittedChatRows): number =>
  cur.rows.reduce((count, row) => (row.role === 'user' ? count + 1 : count), 0)

// Rows draw in order and the sent one is near the end, so search from there; never build a selector from a key.
export function rowElement(box: HTMLElement, key: string): HTMLElement | null {
  const id = mobileNativeChatRowId(key)
  for (let el = box.lastElementChild; el; el = el.previousElementSibling) {
    if (el.getAttribute('data-testid') === id && el instanceof HTMLElement) {
      return el
    }
  }
  return null
}
