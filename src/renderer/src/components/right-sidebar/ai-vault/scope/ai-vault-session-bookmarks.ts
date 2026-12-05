import { useEffect, useSyncExternalStore } from 'react'
import { requireActiveEnvironmentOrNull } from '@/web/runtime/client/web-runtime-session'
import {
  AI_VAULT_BOOKMARKS_UPDATE_REQUIRED,
  aiVaultBookmarkKey
} from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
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
    // The web client's check of its host's capabilities; the desktop always keeps bookmarks.
    isUnsupported: (error) =>
      error instanceof Error && error.message === AI_VAULT_BOOKMARKS_UPDATE_REQUIRED,
    // A web client can be re-paired to another host without reloading.
    hostKey: () => requireActiveEnvironmentOrNull()?.id ?? 'local',
    subscribe: (onState, onStale) => {
      // The desktop pushes its UI state on every change, a phone's bookmark included; a web client's
      // host pushes nothing, so it re-reads whenever this window comes back to the front.
      const stopState = ui.onStateChanged?.((state) => onState(state.aiVaultBookmarks))
      window.addEventListener('focus', onStale)
      return () => {
        stopState?.()
        window.removeEventListener('focus', onStale)
      }
    }
  }
}

let bookmarkStore: AiVaultBookmarkStore | null = null

function store(): AiVaultBookmarkStore {
  bookmarkStore ??= createAiVaultBookmarkStore(rendererBackend())
  return bookmarkStore
}

/** Lets each component fixture start from its own host's list. */
export function resetAiVaultSessionBookmarksForTests(): void {
  bookmarkStore = null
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
