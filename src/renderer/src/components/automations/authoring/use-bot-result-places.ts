import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { botHostTarget } from '@/lib/bot-hosts'
import type { BotResultPlace, BotResultPlaces } from '#shared/bots/connectors/bot-result-places'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const SEARCH_PAUSE_MS = 300
// The most the host takes.
const MAX_SEARCH = 80
const NO_PLACES: readonly BotResultPlace[] = []

type Question = {
  hostId: ExecutionHostId
  botId: string
  /** Counts openings and retries: each asks anew. */
  opening: number
  saved?: string
  query?: string
}

/** The answer to this very question; one to another is as if it never came. */
function useAnswer({ hostId, botId, opening, saved, query }: Question, asks: boolean) {
  const key = JSON.stringify([hostId, botId, opening, saved, query])
  const [got, setGot] = useState<{ key: string; answer: BotResultPlaces | null } | null>(null)
  useEffect(() => {
    if (!asks) {
      return
    }
    let stopped = false
    const ask = async (): Promise<void> => {
      const params = { botId, ...(saved ? { saved } : {}), ...(query ? { query } : {}) }
      const answer = await callRuntimeRpc(botHostTarget(hostId), 'bots.resultPlaces', params).catch(
        () => null
      )
      if (!stopped) {
        setGot({ key, answer })
      }
    }
    const timer = setTimeout(() => void ask(), query ? SEARCH_PAUSE_MS : 0)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [asks, botId, hostId, key, query, saved])
  const current = asks && got?.key === key ? got : null
  return {
    waiting: asks && !current,
    failed: current !== null && current.answer === null,
    answer: current?.answer ?? null
  }
}

/** Where a bot's results can go, asked anew at each `load`. A saved place is checked at once, so a
 *  reason why it no longer works shows before the list is opened. */
export function useBotResultPlaces({
  botId,
  hostId,
  canList,
  saved,
  search
}: {
  botId: string
  hostId: ExecutionHostId
  /** The host lists places for whoever asks; else one is typed. */
  canList: boolean
  saved: string
  /** Words to look for among channels the bot isn't in, or ''. */
  search: string
}) {
  const [asked, setAsked] = useState({ opening: 0, saved })
  const list = useAnswer(
    { hostId, botId, ...asked },
    canList && (asked.opening > 0 || asked.saved !== '')
  )
  const listed = list.answer?.places ?? null
  const query = search.slice(0, MAX_SEARCH)
  const found = useAnswer(
    { hostId, botId, opening: asked.opening, query },
    canList && listed !== null && query.length > 1
  )
  return {
    load: () => setAsked(({ opening }) => ({ opening: opening + 1, saved })),
    loading: list.waiting,
    failed: list.failed,
    searching: found.waiting,
    searchFailed: found.failed || Boolean(found.answer?.failed?.length),
    /** Null while unknown, and where a place can only be typed. */
    listed,
    found: found.answer?.places ?? NO_PLACES,
    typedOnly: !canList || list.answer?.places === null,
    failedApps: list.answer?.failed ?? [],
    hasMore: Boolean(list.answer?.more?.length || found.answer?.more?.length),
    // Not what was said of the place chosen before this one.
    saved: asked.saved === saved ? list.answer?.saved : undefined
  }
}
