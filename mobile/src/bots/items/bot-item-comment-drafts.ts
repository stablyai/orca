import { useCallback, useSyncExternalStore } from 'react'

// Each item's unsent comment text on the phone, for this app session; every open box of the item shows it.
export const botItemCommentDrafts = new Map<string, string>()

const listeners = new Map<string, Set<() => void>>()

/** Every write to an item's draft goes here, so whoever reads it hears it. */
export function writeBotItemCommentDraft(key: string, text: string): void {
  if (text) {
    botItemCommentDrafts.set(key, text)
  } else {
    botItemCommentDrafts.delete(key)
  }
  listeners.get(key)?.forEach((listener) => listener())
}

/** What `read` makes of the item's draft, as it changes. */
function useDraft<T extends string | boolean>(key: string, read: (draft: string) => T): T {
  const subscribe = useCallback(
    (listener: () => void) => {
      const set = listeners.get(key) ?? new Set()
      set.add(listener)
      listeners.set(key, set)
      return () => {
        set.delete(listener)
        if (set.size === 0) {
          listeners.delete(key)
        }
      }
    },
    [key]
  )
  return useSyncExternalStore(subscribe, () => read(botItemCommentDrafts.get(key) ?? ''))
}

/** The item's draft. Two pages can hold one item's box, so none keeps a copy of its own. */
export function useBotItemCommentDraft(key: string): string {
  return useDraft(key, (draft) => draft)
}

/** Whether the item's draft holds no words, as the comment box's reply target reads it. */
export function useBotItemCommentDraftEmpty(key: string): boolean {
  return useDraft(key, (draft) => !draft.trim())
}

/** Keyed by host too: two hosts can hold the same item ids. */
export function botItemCommentDraftKey(hostId: string, uid: string): string {
  return `${hostId}\0${uid}`
}

/** Puts a dropped comment's words back in the box, after anything the owner has typed since. */
export function returnBotItemCommentDraft(key: string, text: string): void {
  const draft = botItemCommentDrafts.get(key) ?? ''
  // Whole lines only: a typed "Not yet" doesn't hold a refused "No".
  if (text.trim() && !`\n${draft}\n`.includes(`\n${text}\n`)) {
    writeBotItemCommentDraft(key, draft.trim() ? `${draft}\n${text}` : text)
  }
}
