import { useMemo, useSyncExternalStore } from 'react'
import {
  createAiVaultBookmarkStore,
  type AiVaultBookmarkBackend,
  type AiVaultBookmarkSnapshot,
  type AiVaultBookmarkStore
} from '../../../src/shared/ai-vault/bookmarks/ai-vault-bookmark-store'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'
import { interpretOrThrowRefusalMessage } from '../transport/rpc/rpc-refusal-message'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { translate } from '../i18n/mobile-i18n'
import {
  agentHistoryBookmarkMutation,
  agentHistoryBookmarksRead
} from './mobile-agent-history-operations'

/** A desktop that predates bookmarks refuses the methods; other failures are passing outages. */
class BookmarksUnsupportedError extends Error {}

function throwIfUnsupported(reply: RpcResponse): void {
  if (!reply.ok && isMobileMethodUnavailableError(reply.error?.code, reply.error?.message)) {
    throw new BookmarksUnsupportedError(reply.error.message)
  }
}

// Read when a request fails, not while the hook renders.
function bookmarksFailed(): string {
  return translate('agentHistory.bookmarks.unavailable', 'Bookmarks are unavailable')
}

// The paired desktop keeps the list, so the phone shows the bookmarks made on the desktop and its web clients.
function mobileBookmarkBackend(client: RpcClient): AiVaultBookmarkBackend {
  return {
    read: async () => {
      const reply = await agentHistoryBookmarksRead.request(client)
      throwIfUnsupported(reply)
      return interpretOrThrowRefusalMessage(
        () => agentHistoryBookmarksRead.interpret(reply),
        bookmarksFailed()
      )
    },
    mutate: async (mutation) => {
      const reply = await agentHistoryBookmarkMutation.request(client, mutation)
      return interpretOrThrowRefusalMessage(
        () => agentHistoryBookmarkMutation.interpret(reply),
        bookmarksFailed()
      )
    },
    isUnsupported: (error) => error instanceof BookmarksUnsupportedError
  }
}

export type MobileAgentHistoryBookmarks = {
  snapshot: AiVaultBookmarkSnapshot
} & Pick<AiVaultBookmarkStore, 'refresh' | 'setBookmarked'>

/** The desktop's bookmark list for this connection; a desktop that predates bookmarks reads as `unavailable`. */
export function useMobileAgentHistoryBookmarks(
  client: RpcClient | null
): MobileAgentHistoryBookmarks {
  const store = useMemo(
    () => createAiVaultBookmarkStore(client ? mobileBookmarkBackend(client) : null),
    [client]
  )
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  return { snapshot, refresh: store.refresh, setBookmarked: store.setBookmarked }
}
