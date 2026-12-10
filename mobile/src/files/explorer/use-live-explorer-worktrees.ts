import { useEffect, useState } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import {
  WORKTREE_PS_FULL_LIMIT,
  admitWorktreeCatalogResponse,
  isWorktreeCatalogRow
} from '../../worktree/catalog/worktree-catalog-snapshot-client'
import { worktreeCatalogRead } from '../../worktree/catalog/worktree-catalog-operations'
import { liveExplorerWorktree, type LiveExplorerWorktree } from './mobile-file-explorer-worktrees'

/** The host's live workspaces for the Files tab's pick sheet: the same catalog the workspace list
 *  reads, so gone workspaces leave the sheet and each row names its directory. Null until the host
 *  has answered — the sheet then falls back to what the bot's chats say. */
export function useLiveExplorerWorktrees(
  client: RpcClient | null,
  connState: ConnectionState
): LiveExplorerWorktree[] | null {
  const [live, setLive] = useState<LiveExplorerWorktree[] | null>(null)
  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stale = false
    const read = async (): Promise<void> => {
      try {
        const reply = await worktreeCatalogRead.request(client, {
          limit: WORKTREE_PS_FULL_LIMIT
        })
        const catalog = worktreeCatalogRead.interpret(reply)
        if (!catalog.accepted || stale) {
          return
        }
        const admission = admitWorktreeCatalogResponse(catalog.value, null)
        if (admission.kind !== 'full' || stale) {
          return
        }
        const rows = admission.worktrees.filter(isWorktreeCatalogRow)
        setLive(
          rows
            .filter((row) => !row.isArchived)
            .map((row) =>
              liveExplorerWorktree({
                id: row.worktreeId,
                path: row.path,
                displayName: row.displayName,
                branch: row.branch || null
              })
            )
        )
      } catch {
        if (!stale) {
          setLive(null)
        }
      }
    }
    void read()
    const unsubscribe = subscribeSharedClientEvents(client, (event) => {
      if (event.type === 'worktreesChanged') {
        void read()
      }
    })
    return () => {
      stale = true
      unsubscribe()
    }
  }, [client, connState])
  return live
}
