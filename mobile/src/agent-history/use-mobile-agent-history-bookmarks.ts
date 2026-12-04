import { useMemo, useSyncExternalStore } from 'react'
import {
  createAiVaultBookmarkStore,
  type AiVaultBookmarkBackend,
  type AiVaultBookmarkSnapshot,
  type AiVaultBookmarkStore
} from '../../../src/shared/ai-vault/bookmarks/ai-vault-bookmark-store'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { interpretOrThrowRefusalMessage } from '../transport/rpc/rpc-refusal-message'
import { translate } from '../i18n/mobile-i18n'
import {
  agentHistoryBookmarkMutation,
  agentHistoryBookmarksRead
} from './mobile-agent-history-operations'

// The paired desktop keeps the list, so the phone shows the bookmarks made on the desktop and its web clients.
function mobileBookmarkBackend(client: RpcClient): AiVaultBookmarkBackend {
  const failed = translate('agentHistory.bookmarks.unavailable', 'Bookmarks are unavailable')
  return {
    read: async () => {
      const reply = await agentHistoryBookmarksRead.request(client)
      return interpretOrThrowRefusalMessage(
        () => agentHistoryBookmarksRead.interpret(reply),
        failed
      )
    },
    mutate: async (mutation) => {
      const reply = await agentHistoryBookmarkMutation.request(client, mutation)
      return interpretOrThrowRefusalMessage(
        () => agentHistoryBookmarkMutation.interpret(reply),
        failed
      )
    }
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
