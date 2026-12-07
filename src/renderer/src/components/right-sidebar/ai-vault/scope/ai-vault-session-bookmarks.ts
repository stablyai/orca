import { useEffect, useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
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

/** The host that keeps this window's bookmarks: a web client can be re-paired without reloading. */
export function aiVaultSessionBookmarkHost(): string {
  return isPairedWebClientWindow() ? (requireActiveEnvironmentOrNull()?.id ?? '') : 'local'
}

function rendererBackend(): AiVaultBookmarkBackend | null {
  const ui = typeof window === 'undefined' ? undefined : window.api?.ui
  const read = ui?.getAiVaultBookmarks
  const mutate = ui?.mutateAiVaultBookmarks
  if (!read || !mutate) {
    return null
  }
  const webClient = isPairedWebClientWindow()
  return {
    read,
    mutate,
    // The web client's check of its host's capabilities; the desktop always keeps bookmarks.
    isUnsupported: (error) =>
      error instanceof Error && error.message === AI_VAULT_BOOKMARKS_UPDATE_REQUIRED,
    hostKey: aiVaultSessionBookmarkHost,
    subscribe: (onState, onStale) => {
      // The desktop pushes its UI state on every change, a phone's bookmark included. A web
      // client's host pushes nothing, so it re-reads when it is paired with another host or its
      // connection comes back, and whenever this window comes back to the front.
      const stopState = ui.onStateChanged?.((state) => onState(state.aiVaultBookmarks))
      let connection: string | null = null
      const stopStatus = webClient
        ? window.api.runtimeEnvironments?.onStatusChanged?.((snapshot) => {
            const next = `${snapshot.environmentId}:${snapshot.pairingRevision}:${snapshot.verification === 'verified'}`
            if (next !== connection) {
              connection = next
              onStale()
            }
          })
        : undefined
      window.addEventListener('focus', onStale)
      return () => {
        stopState?.()
        stopStatus?.()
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

export function refreshAiVaultSessionBookmarks(): Promise<void> {
  return store().refresh()
}

export function readAiVaultSessionBookmarkStatus(): AiVaultBookmarkSnapshot['status'] {
  return store().getSnapshot().status
}

export function isAiVaultSessionBookmarked(session: AiVaultSession): boolean {
  return store().getSnapshot().keys.has(aiVaultBookmarkKey(session))
}

/** `note` on an add puts a removed bookmark's note back, as Undo does. */
export function setAiVaultSessionBookmarked(
  session: AiVaultSession & { note?: string },
  bookmarked: boolean
): Promise<void> {
  return store().setBookmarked(session, bookmarked)
}

function noteIn(snapshot: AiVaultBookmarkSnapshot, session: AiVaultSession): string | undefined {
  const key = aiVaultBookmarkKey(session)
  return snapshot.bookmarks.find((bookmark) => aiVaultBookmarkKey(bookmark) === key)?.note
}

export function useAiVaultSessionBookmarkNote(session: AiVaultSession): string | undefined {
  return noteIn(useAiVaultSessionBookmarks(), session)
}

export function readAiVaultSessionBookmarkNote(session: AiVaultSession): string | undefined {
  return noteIn(store().getSnapshot(), session)
}

/** An empty note clears it. */
export function setAiVaultSessionBookmarkNote(
  session: AiVaultSession,
  note: string
): Promise<void> {
  return store().setNote(session, note)
}
