// What the owner has typed to each chat in the Bots page's panel, kept per chat while the panel
// moves to another chat or closes, so a draft or a message that failed to send is there on return.
// In memory only: a restart starts empty, as the panel itself does.
import { useCallback, useSyncExternalStore } from 'react'

const drafts = new Map<string, string>()
const listeners = new Map<string, Set<() => void>>()

function notify(key: string): void {
  listeners.get(key)?.forEach((listener) => listener())
}

export function readBotViewDraft(key: string): string {
  return drafts.get(key) ?? ''
}

export function writeBotViewDraft(key: string, text: string): void {
  if (text) {
    drafts.set(key, text)
  } else {
    drafts.delete(key)
  }
  notify(key)
}

/** A failed message comes back ahead of whatever was typed since, so neither is lost. */
export function draftWithReturnedMessage(current: string, failed: string): string {
  return current.trim() ? `${failed}\n\n${current}` : failed
}

/** Puts a message that failed to send back in its chat's draft, mounted panel or not. */
export function returnBotViewDraft(key: string, failed: string): void {
  writeBotViewDraft(key, draftWithReturnedMessage(readBotViewDraft(key), failed))
}

export function useBotViewDraft(key: string): [string, (text: string) => void] {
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
  const read = useCallback(() => readBotViewDraft(key), [key])
  const text = useSyncExternalStore(subscribe, read, read)
  const write = useCallback((next: string) => writeBotViewDraft(key, next), [key])
  return [text, write]
}

export function resetBotViewDraftsForTests(): void {
  drafts.clear()
  listeners.clear()
}
