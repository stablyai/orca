import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { botHostTarget } from '@/lib/bot-hosts'
import type { BotResultPlace, BotResultPlaces } from '#shared/bots/connectors/bot-result-places'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const SEARCH_PAUSE_MS = 300
const NO_PLACES: readonly BotResultPlace[] = []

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
  /** The host has the list; an older one takes a typed name or link. */
  canList: boolean
  saved: string
  /** Words to look for among channels the bot isn't in, or ''. */
  search: string
}) {
  const [answer, setAnswer] = useState<(BotResultPlaces & { about: string }) | null>(null)
  const [found, setFound] = useState<{ search: string; places: readonly BotResultPlace[] } | null>(
    null
  )
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const latest = useRef(0)
  const ask = useCallback(
    (more: { saved?: string; query?: string }) =>
      callRuntimeRpc(botHostTarget(hostId), 'bots.resultPlaces', { botId, ...more }),
    [botId, hostId]
  )
  const load = useCallback(async (): Promise<void> => {
    if (!canList) {
      return
    }
    const call = ++latest.current
    setState('loading')
    const next = await ask(saved ? { saved } : {}).catch(() => null)
    if (call === latest.current) {
      setState(next ? 'idle' : 'failed')
      setAnswer((before) => (next ? { ...next, about: saved } : before))
    }
  }, [ask, canList, saved])

  const checksSaved = useRef(saved !== '')
  useEffect(() => {
    if (checksSaved.current) {
      checksSaved.current = false
      void load()
    }
  }, [load])

  const listed = answer?.places ?? null
  const searches = canList && listed !== null && search.length > 1
  useEffect(() => {
    if (!searches) {
      return
    }
    let stopped = false
    const timer = setTimeout(async () => {
      const next = await ask({ query: search }).catch(() => null)
      if (!stopped) {
        setFound({ search, places: next?.places ?? NO_PLACES })
      }
    }, SEARCH_PAUSE_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [ask, search, searches])

  return {
    load,
    loading: state === 'loading',
    failed: state === 'failed',
    searching: searches && found?.search !== search,
    /** Null while unknown, and where a place can only be typed. */
    listed,
    found: found?.places ?? NO_PLACES,
    typedOnly: !canList || answer?.places === null,
    failedApps: answer?.failed ?? [],
    hasMore: Boolean(answer?.more?.length),
    // Not what was said of the place chosen before this one.
    saved: answer?.about === saved ? answer.saved : undefined
  }
}
