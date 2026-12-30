import { useCallback, useSyncExternalStore } from 'react'
import {
  insertDictationText,
  type MobileDictationAnchor
} from '../../dictation/mobile-dictation-text-insertion'

// Each item's unsent comment text on the phone, for this app session.
export const botItemCommentDrafts = new Map<string, string>()
const listeners = new Map<string, Set<() => void>>()

/** A late photo, a refused comment or dictation can reach the same item in more than one box. */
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

export function useBotItemCommentDraftEmpty(key: string): boolean {
  return useSyncExternalStore(
    useDraftSubscription(key),
    () => !botItemCommentDrafts.get(key)?.trim()
  )
}

export function useBotItemCommentDraft(key: string): string {
  return useSyncExternalStore(useDraftSubscription(key), () => botItemCommentDrafts.get(key) ?? '')
}

export function botItemCommentEditor(key: string) {
  let latest: string | undefined
  return {
    write(text: string) {
      latest = text || undefined
      writeBotItemCommentDraft(key, text)
    },
    capture(anchor: MobileDictationAnchor | null) {
      latest = botItemCommentDrafts.get(key)
      return {
        insert(text: string): boolean {
          if (botItemCommentDrafts.get(key) !== latest) {
            return false
          }
          writeBotItemCommentDraft(key, insertDictationText(latest ?? '', text, anchor).text)
          return true
        }
      }
    }
  }
}

/** Puts a dropped comment's words back in the box, after anything the owner has typed since. */
export function returnBotItemCommentDraft(key: string, text: string): void {
  const draft = botItemCommentDrafts.get(key) ?? ''
  // Whole lines only: a typed "Not yet" doesn't hold a refused "No".
  if (text.trim() && !`\n${draft}\n`.includes(`\n${text}\n`)) {
    writeBotItemCommentDraft(key, draft.trim() ? `${draft}\n${text}` : text)
  }
}
