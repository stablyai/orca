import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BotWishPage } from '../../../../src/shared/bots/wishes/bot-wish'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { readBotWishes } from './bot-wish-operations'

export type BotWishes = { wishes: readonly BotWishPage[]; reread: () => void }

const NONE: readonly BotWishPage[] = []

/** The bot's requests this phone's person may decide, read while `client` is there and again with `reads`. */
export function useBotWishes(client: RpcClient | null, botId: string, reads: number): BotWishes {
  const [read, setRead] = useState({ botId, wishes: NONE })
  const [again, setAgain] = useState(0)
  const last = useRef(NONE)
  useEffect(() => {
    if (!client) {
      return
    }
    let current = true
    void readBotWishes(client, botId, last.current).then((wishes) => {
      // A failed read keeps the last rows.
      if (current && wishes) {
        last.current = wishes
        setRead({ botId, wishes })
      }
    })
    return () => {
      current = false
    }
  }, [client, botId, reads, again])
  const reread = useCallback(() => setAgain((count) => count + 1), [])
  const wishes = read.botId === botId ? read.wishes : NONE
  return useMemo(() => ({ wishes, reread }), [wishes, reread])
}
