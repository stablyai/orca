// The Home tab's item search: the bot's host matches its items' words and their comments', open and
// closed, best first, asked once typing pauses.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { createBotHostSearchHook } from '../../../../../shared/bots/use-bot-host-search'

const useBotHostSearch = createBotHostSearchHook({ useCallback, useEffect, useMemo, useState })

/** The items one search shows; past them, a note asks for more words. */
const SEARCH_LIMIT = 50

/** What `bots.items.search` answers, as far as the Home tab reads it. */
type BotItemsSearchRead = {
  items: BotItem[]
  matches: { item: number; events: { snippet: string }[] }[]
  nextCursor?: string
}

/** One found item and the best comment words that matched; null when only its own fields did. */
export type BotItemSearchHit = { item: BotItem; snippet: string | null }

export type BotItemsSearch = {
  hits: BotItemSearchHit[]
  /** More items matched than the search shows. */
  more: boolean
  pending: boolean
  failed: boolean
  retry: () => void
}

/** Null with no query. `freshness` changes when the bot's items do, so the shown hits follow them. */
export function useBotItemsSearch(
  bot: Bot,
  query: string,
  freshness: unknown
): BotItemsSearch | null {
  const { hostId, id } = bot
  const ask = useCallback(
    (text: string) =>
      callBotRpc<BotItemsSearchRead>({ hostId }, 'bots.items.search', {
        botId: id,
        query: text,
        all: true,
        limit: SEARCH_LIMIT
      }).catch((error: unknown) => {
        console.error('Failed to search bot items:', error)
        throw error
      }),
    [hostId, id]
  )
  const search = useBotHostSearch(ask, query, freshness)
  return useMemo(() => {
    if (!search) {
      return null
    }
    const { result, pending, failed, retry } = search
    return {
      hits: result ? searchHits(result) : [],
      more: result?.nextCursor !== undefined,
      pending,
      failed,
      retry
    }
  }, [search])
}

/** The hits in the host's rank order, which `matches` gives. */
function searchHits(read: BotItemsSearchRead): BotItemSearchHit[] {
  const byNumber = new Map(read.items.map((item) => [item.number, item]))
  return read.matches.flatMap((match) => {
    const item = byNumber.get(match.item)
    return item ? [{ item, snippet: match.events[0]?.snippet ?? null }] : []
  })
}
