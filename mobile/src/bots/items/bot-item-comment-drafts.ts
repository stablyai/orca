import {
  insertDictationText,
  type MobileDictationAnchor
} from '../../dictation/mobile-dictation-text-insertion'

import {
  durableDraftRow,
  durableDraftRowKey,
  pageDraftRowBackend,
  type DurableDraftRow
} from '../../drafts/durable-draft-rows'
import { useCallback, useEffect, useSyncExternalStore } from 'react'

// Each item's unsent text and the open box showing it.
export const botItemCommentDrafts = new Map<string, string>()
const rows = new Map<string, DurableDraftRow>()
function rowFor(key: string): DurableDraftRow {
  const existing = rows.get(key)
  if (existing) {
    return existing
  }
  const storageKey = durableDraftRowKey('bot-item-comment', '', key)
  const row = durableDraftRow(storageKey, {
    backend: () => pageDraftRowBackend(storageKey),
    snapshot: () => botItemCommentDrafts.get(key) ?? null,
    restore: (text) => {
      if (typeof text === 'string' && !botItemCommentDrafts.has(key)) {
        botItemCommentDrafts.set(key, text)
        listeners.get(key)?.forEach((listener) => listener())
      }
    }
  })
  rows.set(key, row)
  return row
}
export async function loadBotItemCommentDraft(key: string): Promise<boolean> {
  const row = rowFor(key)
  await row.load()
  return row.state() === 'loaded'
}
export const persistBotItemCommentDraft = (key: string) => rowFor(key).persist()

const listeners = new Map<string, Set<() => void>>()

/** A late photo, a refused comment or dictation can reach the same item in more than one box. */
export function writeBotItemCommentDraft(key: string, text: string): void {
  if (text) {
    botItemCommentDrafts.set(key, text)
  } else {
    botItemCommentDrafts.delete(key)
  }
  listeners.get(key)?.forEach((listener) => listener())
  rowFor(key).save(text ? 'deferred' : 'immediate')
}

export function botItemCommentDraftKey(hostId: string, uid: string): string {
  return `${hostId}\0${uid}`
}

function useDraftSubscription(key: string) {
  useEffect(() => {
    void loadBotItemCommentDraft(key)
  }, [key])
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
