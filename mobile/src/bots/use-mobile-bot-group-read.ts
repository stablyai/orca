import { useEffect } from 'react'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import { botGroupTurnHasSavedEnd } from '#shared/bots/groups/bot-group-turn-end'
import { useAppActive } from '../hooks/use-now'
import { worktreeReadStateWrite } from '../host-screen/workspace-actions/workspace-row-menu-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** Reads the group's unread once its room is loaded or comes back to the front, and at each reply
 *  while it is there. As on the desktop, that is the whole group's, wherever the room is scrolled. */
export function useMobileBotGroupRead(
  client: RpcClient,
  worktreeId: string | undefined,
  messages: readonly BotGroupMessage[] | undefined,
  shown: boolean
): void {
  const front = useAppActive() && shown && messages !== undefined
  // A reply lands under the newest post or as a line of its own.
  const last = messages?.at(-1)
  const newest = JSON.stringify([
    last?.id,
    last?.turns.filter(botGroupTurnHasSavedEnd).length,
    last?.remoteAsks?.map((ask) => ask.reply?.kind)
  ])
  useEffect(() => {
    if (front && worktreeId) {
      const read = { worktree: `id:${worktreeId}`, isUnread: false }
      // Never held for a reconnect: by then the reader may have left.
      const options = { failWhenDisconnected: true }
      void worktreeReadStateWrite.request(client, read, options).catch(() => {})
    }
  }, [client, front, newest, worktreeId])
}
