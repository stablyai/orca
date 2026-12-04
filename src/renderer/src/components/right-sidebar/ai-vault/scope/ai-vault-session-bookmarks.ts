import { useEffect, useSyncExternalStore } from 'react'
import { aiVaultBookmarkKey } from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import {
  createAiVaultBookmarkStore,
  type AiVaultBookmarkBackend,
  type AiVaultBookmarkSnapshot,
  type AiVaultBookmarkStore
} from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmark-store'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

function rendererBackend(): AiVaultBookmarkBackend | null {
  const ui = typeof window === 'undefined' ? undefined : window.api?.ui
  const read = ui?.getAiVaultBookmarks
  const mutate = ui?.mutateAiVaultBookmarks
  if (!read || !mutate) {
    return null
  }
  return {
    read,
    mutate,
    subscribe: (onState) => {
      // The desktop pushes its UI state on every change, a phone's bookmark included; a web client's
      // host pushes nothing, so it re-reads whenever this window comes back to the front.
      const stopState = ui.onStateChanged?.((state) => onState(state.aiVaultBookmarks))
      const onFocus = (): void => {
        read().then(onState, () => {})
      }
      window.addEventListener('focus', onFocus)
      return () => {
        stopState?.()
        window.removeEventListener('focus', onFocus)
      }
    }
  }
}

let bookmarkStore: { read: unknown; store: AiVaultBookmarkStore } | null = null

// Why: component fixtures swap the host's methods between renders; a store keeps the backend it was made with.
function store(): AiVaultBookmarkStore {
  const read = typeof window === 'undefined' ? undefined : window.api?.ui?.getAiVaultBookmarks
  if (!bookmarkStore || bookmarkStore.read !== read) {
    bookmarkStore = { read, store: createAiVaultBookmarkStore(rendererBackend()) }
  }
  return bookmarkStore.store
}

function subscribeToBookmarks(listener: () => void): () => void {
  return store().subscribe(listener)
}

function readSnapshot(): AiVaultBookmarkSnapshot {
  return store().getSnapshot()
}

export function useAiVaultSessionBookmarks(): AiVaultBookmarkSnapshot {
  return useSyncExternalStore(subscribeToBookmarks, readSnapshot)
}

export function useIsAiVaultSessionBookmarked(session: AiVaultSession): boolean {
  return useAiVaultSessionBookmarks().keys.has(aiVaultBookmarkKey(session))
}

/** Re-reads the host's list when the panel opens, so a web client sees a phone's latest change. */
export function useRefreshAiVaultSessionBookmarksOnMount(): void {
  useEffect(() => {
    void store().refresh()
  }, [])
}

export function isAiVaultSessionBookmarked(session: AiVaultSession): boolean {
  return store().getSnapshot().keys.has(aiVaultBookmarkKey(session))
}

export function setAiVaultSessionBookmarked(
  session: AiVaultSession,
  bookmarked: boolean
): Promise<void> {
  return store().setBookmarked(session, bookmarked)
}
