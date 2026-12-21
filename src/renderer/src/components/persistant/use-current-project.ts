import { useMemo, useSyncExternalStore } from 'react'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { readBook, storageKey } from './memory'

function subscribe(refresh: () => void) {
  window.addEventListener('persistant-update', refresh)
  window.addEventListener('storage', refresh)
  return () => {
    window.removeEventListener('persistant-update', refresh)
    window.removeEventListener('storage', refresh)
  }
}

export function useCurrentProject(workspace: string | null, host: string | null) {
  const auth = useAppStoreKey('orcaProfileAuthStatus')
  const group = useAppStoreEntry('activeGroupIdByWorktree', workspace)
  const tab = useAppStoreEntry(
    'groupsByWorktree',
    workspace,
    (groups) => (group ? groups?.find((g) => g.id === group) : groups?.[0])?.activeTabId
  )
  const session = useAppStoreEntry(
    'unifiedTabsByWorktree',
    workspace,
    (tabs) =>
      tabs?.find(
        (t) =>
          t.id === tab &&
          t.contentType === 'agent-session' &&
          (!t.executionHostId || t.executionHostId === host)
      )?.entityId
  )
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      if (!auth?.activeProfileId || !workspace || !host || !session) {
        return null
      }
      try {
        const key = storageKey(
          auth.activeProfileId,
          auth.cloud?.userId ?? null,
          host,
          workspace,
          auth.signInOrigin
        )
        return localStorage.getItem(key)
      } catch {
        return null
      }
    },
    () => null
  )
  return useMemo(() => {
    if (!raw || !session) {
      return null
    }
    try {
      const book = readBook(raw)
      const current = book.sessions.find((s) => s.id === session)?.current
      return book.paused ? null : (book.items.find((w) => w.id === current)?.project ?? null)
    } catch {
      return null
    }
  }, [raw, session])
}
