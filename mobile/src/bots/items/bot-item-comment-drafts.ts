import { useCallback, useSyncExternalStore } from 'react'

// Each item's unsent comment text on the phone, for this app session, and the open box showing it.
export const botItemCommentDrafts = new Map<string, string>()
// The open box of each item, so text set from outside it (a late photo's [Image #N]) shows in its field.
export const shownBotItemCommentDrafts = new Map<string, (next: string) => void>()

const listeners = new Map<string, Set<() => void>>()

/** Every write to an item's draft goes here, so whoever reads whether it is empty hears it. */
export function writeBotItemCommentDraft(key: string, text: string): void {
  if (text) {
    botItemCommentDrafts.set(key, text)
  } else {
    botItemCommentDrafts.delete(key)
  }
  listeners.get(key)?.forEach((listener) => listener())
}

/** Whether the item's draft holds no words, as the comment box's reply target reads it. */
export function useBotItemCommentDraftEmpty(key: string): boolean {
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
  return useSyncExternalStore(subscribe, () => !botItemCommentDrafts.get(key)?.trim())
}

/** Keyed by host too: two hosts can hold the same item ids. */
export function botItemCommentDraftKey(hostId: string, uid: string): string {
  return `${hostId}\0${uid}`
}

/** Sets an item's draft, in its box when one shows. */
function setBotItemCommentDraft(key: string, text: string): void {
  const shown = shownBotItemCommentDrafts.get(key)
  if (shown) {
    shown(text)
  } else {
    writeBotItemCommentDraft(key, text)
  }
}

const COMMENT_SCOPE = 'bot-item-comment:'

export function botItemCommentScope(key: string): string {
  return COMMENT_SCOPE + key
}

// The floating recorder can finish after Back has unmounted the item's session.
export function editBotItemCommentScope(scope: string, edit: (draft: string) => string): boolean {
  if (!scope.startsWith(COMMENT_SCOPE)) {
    return false
  }
  const key = scope.slice(COMMENT_SCOPE.length)
  setBotItemCommentDraft(key, edit(botItemCommentDrafts.get(key) ?? ''))
  return true
}

/** Puts a dropped comment's words back in the box, after anything the owner has typed since. */
export function returnBotItemCommentDraft(key: string, text: string): void {
  const draft = botItemCommentDrafts.get(key) ?? ''
  // Whole lines only: a typed "Not yet" doesn't hold a refused "No".
  if (text.trim() && !`\n${draft}\n`.includes(`\n${text}\n`)) {
    setBotItemCommentDraft(key, draft.trim() ? `${draft}\n${text}` : text)
  }
}
