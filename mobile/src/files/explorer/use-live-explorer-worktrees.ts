import { useEffect, useRef, useState } from 'react'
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
 *  has answered — the sheet then falls back to what the bot's chats say. A failed refresh keeps the
 *  last confirmed catalog rather than unproving rows the host did confirm. */
export function useLiveExplorerWorktrees(
  client: RpcClient | null,
  connState: ConnectionState
): LiveExplorerWorktree[] | null {
  const [live, setLive] = useState<LiveExplorerWorktree[] | null>(null)
  const latestRead = useRef(0)
  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stale = false
    const read = async (): Promise<void> => {
      // Only the newest read may apply: two overlapping reads share this hook's state, so an
      // older reply landing late would otherwise undo a newer catalog.
      const epoch = ++latestRead.current
      try {
        const reply = await worktreeCatalogRead.request(client, {
          limit: WORKTREE_PS_FULL_LIMIT
        })
        if (stale || epoch !== latestRead.current) {
          return
        }
        const catalog = worktreeCatalogRead.interpret(reply)
        if (!catalog.accepted) {
          return
        }
        const admission = admitWorktreeCatalogResponse(catalog.value, null)
        if (admission.kind !== 'full' || stale || epoch !== latestRead.current) {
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
        // A timed-out refresh keeps the last confirmed catalog; a first read that failed leaves null.
      }
    }
    void read()
    const unsubscribe = subscribeSharedClientEvents(client, (event) => {
      if (event.type === 'worktreesChanged' || event.type === 'ready') {
        // A reopened stream reports ready while connState stays connected; its snapshot may be stale.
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
