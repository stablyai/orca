import { useEffect, useState } from 'react'
import type { BotWishPage } from '../../../../src/shared/bots/wishes/bot-wish'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { readBotWishes } from './bot-wish-operations'

const NONE: readonly BotWishPage[] = []

/** The bot's requests this phone's person may decide, read while `client` is there and again with `reads`. */
export function useBotWishes(
  client: RpcClient | null,
  botId: string,
  reads: number
): readonly BotWishPage[] {
  const [read, setRead] = useState({ botId, wishes: NONE })
  useEffect(() => {
    if (!client) {
      return
    }
    let current = true
    void readBotWishes(client, botId).then((wishes) => {
      // A failed read keeps the last rows.
      if (current && wishes) {
        setRead({ botId, wishes })
      }
    })
    return () => {
      current = false
    }
  }, [client, botId, reads])
  return read.botId === botId ? read.wishes : NONE
}
