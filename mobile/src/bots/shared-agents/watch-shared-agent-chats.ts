import {
  BOT_WORK_KINDS,
  botChangeConcerns,
  readBotChangeScope
} from '../../../../src/shared/bots/core/bot-change-scope'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { BOT_CHAT_TREE_READ_GAP_MS } from '../chat-tree/bot-chat-tree-reads'

export function watchSharedAgentChats(client: RpcClient, botId: string, read: () => Promise<void>) {
  let busy = false
  let again = false
  let due = 0
  // A ready stream can start the first read now. A slow handshake must not hold it up.
  let timer = setTimeout(refresh, 0)

  function refresh(): void {
    if (busy) {
      again = true
      return
    }
    clearTimeout(timer)
    const wait = due - Date.now()
    if (wait > 0) {
      timer = setTimeout(refresh, wait)
      return
    }
    due = Date.now() + BOT_CHAT_TREE_READ_GAP_MS
    busy = true
    void read().finally(() => {
      busy = false
      if (again) {
        again = false
        refresh()
      }
    })
  }

  const unsubscribe = subscribeSharedClientEvents(client, (event) => {
    if (
      event.type === 'ready' ||
      (event.type === 'botsChanged' &&
        botChangeConcerns(readBotChangeScope(event), { botId, kinds: BOT_WORK_KINDS }))
    ) {
      refresh()
    }
  })
  return () => {
    unsubscribe()
    again = false
    clearTimeout(timer)
  }
}
