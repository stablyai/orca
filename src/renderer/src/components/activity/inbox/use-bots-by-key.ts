import { useMemo, useState, useSyncExternalStore } from 'react'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'

// Any catalog change gives a new bot list; the same selected bots keep the map, so the prune doesn't rerun.
function createSelectedBotsSelector() {
  let last = new Map<string, Bot>()
  return (allBots: readonly Bot[], botKeys: string): Map<string, Bot> => {
    const wanted = new Set(botKeys.split('\u0001'))
    const next = new Map<string, Bot>(
      allBots.flatMap((bot) => (wanted.has(botRefKey(bot)) ? [[botRefKey(bot), bot]] : []))
    )
    if (next.size !== last.size || [...next].some(([key, bot]) => last.get(key) !== bot)) {
      last = next
    }
    return last
  }
}

/** The listed bots named by `botKeys`, joined by `\u0001`. */
export function useBotsByKey(botKeys: string): ReadonlyMap<string, Bot> {
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const [selectBots] = useState(createSelectedBotsSelector)
  return useMemo(() => selectBots(allBots, botKeys), [selectBots, allBots, botKeys])
}
