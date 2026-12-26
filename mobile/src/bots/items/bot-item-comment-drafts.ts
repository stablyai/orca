import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react'

// All mounted copies of an item share its unsent comment for this app session.
export const botItemCommentDrafts = new Map<string, string>()
const listeners = new Map<string, Set<() => void>>()

export function writeBotItemCommentDraft(key: string, text: string): void {
  if (text) {
    botItemCommentDrafts.set(key, text)
  } else {
    botItemCommentDrafts.delete(key)
  }
  listeners.get(key)?.forEach((listener) => listener())
}

function useDraftSubscription(key: string) {
  return useCallback(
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
}

// A covered editor catches up before paint on return, without running autocomplete for another box.
export function useBotItemCommentDraft(key: string, shown: boolean): string {
  const [text, setText] = useState(() => botItemCommentDrafts.get(key) ?? '')
  const subscribe = useDraftSubscription(key)
  useLayoutEffect(() => {
    if (!shown) {
      return
    }
    const refresh = () => setText(botItemCommentDrafts.get(key) ?? '')
    refresh()
    return subscribe(refresh)
  }, [key, shown, subscribe])
  return text
}

/** The reply target only needs to know when the draft gains or loses its last word. */
export function useBotItemCommentDraftEmpty(key: string): boolean {
  const subscribe = useDraftSubscription(key)
  return useSyncExternalStore(subscribe, () => !botItemCommentDrafts.get(key)?.trim())
}

/** Servers behind the same paired computer can reuse an item id. */
export function botItemCommentDraftKey(hostKey: string, uid: string): string {
  return `${hostKey}\0${uid}`
}

const COMMENT_SCOPE = 'bot-item-comment:'

export function botItemCommentScope(key: string): string {
  return COMMENT_SCOPE + key
}

export function botItemUidFromCommentScope(hostKey: string, scope: string): string | undefined {
  const prefix = botItemCommentScope(botItemCommentDraftKey(hostKey, ''))
  return scope.startsWith(prefix) ? scope.slice(prefix.length) : undefined
}

// The floating recorder can finish after Back has unmounted the item's session.
export function editBotItemCommentScope(scope: string, edit: (draft: string) => string): boolean {
  if (!scope.startsWith(COMMENT_SCOPE)) {
    return false
  }
  const key = scope.slice(COMMENT_SCOPE.length)
  writeBotItemCommentDraft(key, edit(botItemCommentDrafts.get(key) ?? ''))
  return true
}

/** Puts a dropped comment's words back in the box, after anything the owner has typed since. */
export function returnBotItemCommentDraft(key: string, text: string): void {
  const draft = botItemCommentDrafts.get(key) ?? ''
  // Whole lines only: a typed "Not yet" doesn't hold a refused "No".
  if (text.trim() && !`\n${draft}\n`.includes(`\n${text}\n`)) {
    writeBotItemCommentDraft(key, draft.trim() ? `${draft}\n${text}` : text)
  }
}
