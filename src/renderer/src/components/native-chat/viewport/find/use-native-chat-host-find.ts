import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatFindHit,
  NativeChatFindResult
} from '../../../../../../shared/native-chat/find/native-chat-session-find'
import { isTextSearchQueryTooLarge } from '../../../../../../shared/text-search/text-match-ranges'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  useNativeChatFindMatches,
  type NativeChatFindMatches
} from './use-native-chat-find-matches'
import {
  mergeNativeChatFindMatches,
  nativeChatFindDrawnRange,
  nativeChatFindEntryOf,
  nativeChatFindHostIndexAt,
  type NativeChatHostFind
} from './native-chat-host-find'

/** Typing settles before the host is asked; a settled message or a scroll waits a little longer. */
const QUERY_DELAY_MS = 100
const REFRESH_DELAY_MS = 300
const TRANSCRIPT_COLUMN_SELECTOR = '[data-native-chat-transcript-column]'

/** Changes only when a stored message settles: streaming words never ask the host again. */
function settledKey(items: readonly AgentJournalRenderItem[]): string {
  let count = 0
  let last = ''
  for (const item of items) {
    const { body } = item
    if (body.kind === 'message' && body.state !== 'running') {
      count++
      last = `${item.itemId}:${item.revision}`
    }
  }
  return `${count}:${last}`
}

/** Only a host without the method falls back for good; any other failure tries again later. */
const isUnsupported = (error: unknown): boolean =>
  error instanceof RuntimeRpcCallError && error.code === 'method_not_found'

type Landing = NativeChatFindHit & { query: string; step: 'start' | 'opening' | 'revealing' }
type DrawnRange = { from: number; to: number }

/** Whole-chat Find: the host counts settled stored messages, the drawn transcript adds live, tool
 *  and reasoning text, and a hit outside the drawn rows is brought in before it is selected. */
export function useNativeChatHostFind({
  host,
  revealRow,
  ...drawnArgs
}: Parameters<typeof useNativeChatFindMatches>[0] & {
  host: NativeChatHostFind | null
  revealRow: (messageId: string) => void
}): Pick<NativeChatFindMatches, 'matchCount' | 'activeIndex' | 'step'> {
  const { query, isVisible, rootRef, restoredQuery } = drawnArgs
  // A hidden window asks the host nothing, as a hidden pane doesn't.
  const windowShown = useSyncExternalStore(subscribeWindowParkVisibility, getWindowParkVisible)
  const [unsupported, setUnsupported] = useState(false)
  const active =
    host !== null &&
    !unsupported &&
    isVisible &&
    windowShown &&
    query.length > 0 &&
    !isTextSearchQueryTooLarge(query)
  const [result, setResult] = useState<
    (NativeChatFindResult & { query: string; range: DrawnRange | undefined }) | null
  >(null)
  const [hostActive, setHostActive] = useState<{ query: string; place: number } | null>(null)
  const [range, setRange] = useState<DrawnRange | undefined>()
  const [drawnMatches, setDrawnMatches] = useState<readonly Range[]>([])
  const landingRef = useRef<Landing | null>(null)
  const stepRef = useRef<AbortController | null>(null)
  // A bar restored with its chat has searched already: it keeps the reader's place.
  const searchedQueryRef = useRef<string | null>(restoredQuery ?? null)
  const items = host?.items
  const sequenceOf = useMemo(
    () => new Map((items ?? []).map((item) => [item.itemId, item.sequence])),
    [items]
  )
  const liveItems = host?.liveItems
  const settled = useMemo(() => (liveItems ? settledKey(liveItems) : ''), [liveItems])

  // A hit is selected once its row draws: loaded rows scroll in, others replace the window first.
  const settleLanding = (matches: readonly Range[]): void => {
    const landing = landingRef.current
    if (!landing || !host || landing.query !== query) {
      return
    }
    const inRow = matches.flatMap((match, index) =>
      nativeChatFindEntryOf(match) === landing.itemId ? [index] : []
    )
    if (landing.occurrence < inRow.length) {
      landingRef.current = null
      setHostActive(null)
      drawn.select(inRow[landing.occurrence])
      return
    }
    if (inRow.length > 0 || landing.step === 'revealing') {
      // Drawn but clipped (a folded prompt): the count keeps its place, so Next moves past it.
      return
    }
    if (sequenceOf.has(landing.itemId)) {
      landing.step = 'revealing'
      revealRow(landing.itemId)
    } else if (host.liveItems.some((item) => item.itemId === landing.itemId)) {
      host.returnToLive()
    } else if (landing.step === 'start') {
      landing.step = 'opening'
      void host.openAt(landing.sequence).then((opened) => {
        if (!opened && landingRef.current === landing) {
          landingRef.current = null
        }
      })
    }
  }
  const onSearched = (matches: readonly Range[]): void => {
    const column = rootRef.current?.querySelector(TRANSCRIPT_COLUMN_SELECTOR)
    const next = column ? nativeChatFindDrawnRange(column, sequenceOf) : undefined
    setRange((current) =>
      current?.from === next?.from && current?.to === next?.to ? current : next
    )
    setDrawnMatches(matches)
    settleLanding(matches)
  }
  const drawn = useNativeChatFindMatches({ ...drawnArgs, onSearched })
  // Async answers land through the latest render's view, and only for the query they answer.
  const landRef = useRef((_hit: NativeChatFindHit, _for: string) => {})
  const drawnMatchesRef = useRef(drawnMatches)
  useLayoutEffect(() => {
    drawnMatchesRef.current = drawnMatches
    landRef.current = (hit, forQuery) => {
      if (forQuery === query) {
        landingRef.current = { ...hit, query, step: 'start' }
        settleLanding(drawnMatches)
      }
    }
  })

  const search = host?.search
  useEffect(() => {
    // A new query, or Find stopping, drops a step or landing still on its way.
    return () => {
      stepRef.current?.abort()
      landingRef.current = null
    }
  }, [active, query])
  useEffect(() => {
    if (!active || !search) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const fresh = searchedQueryRef.current === query
    const timer = setTimeout(
      () => {
        void (async () => {
          // A far first hit lands before the whole chat is counted; one on screen needs no host.
          if (!fresh && drawnMatchesRef.current.length === 0) {
            const first = await search({ query, anchor: range?.from, firstOnly: true }, signal)
            if (first.match && drawnMatchesRef.current.length === 0) {
              landRef.current(first.match, query)
            }
          }
          const full = await search({ query, range, anchor: range?.from }, signal)
          searchedQueryRef.current = query
          setResult({ ...full, query, range })
        })().catch((error: unknown) => {
          if (!signal.aborted && isUnsupported(error)) {
            setUnsupported(true)
          }
        })
      },
      fresh ? REFRESH_DELAY_MS : QUERY_DELAY_MS
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [active, search, query, range, settled])

  const merge = useMemo(
    () =>
      active && result?.query === query
        ? mergeNativeChatFindMatches(drawnMatches, result, result.range, sequenceOf)
        : null,
    [active, drawnMatches, query, result, sequenceOf]
  )
  const pendingPlace = hostActive?.query === query ? hostActive.place : -1
  const drawnPlace =
    merge && drawn.activeIndex >= 0 ? (merge.positions[drawn.activeIndex] ?? -1) : -1
  const activePlace = pendingPlace >= 0 ? pendingPlace : drawnPlace

  const step = useCallback(
    (direction: 1 | -1) => {
      if (!merge || !search) {
        drawn.step(direction)
        return
      }
      const { total, positions } = merge
      if (total === 0) {
        return
      }
      const next =
        activePlace < 0
          ? direction > 0
            ? 0
            : total - 1
          : (activePlace + direction + total) % total
      const index = positions.indexOf(next)
      stepRef.current?.abort()
      if (index !== -1) {
        landingRef.current = null
        setHostActive(null)
        drawn.select(index)
        return
      }
      setHostActive({ query, place: next })
      const controller = new AbortController()
      stepRef.current = controller
      void search(
        { query, range, index: nativeChatFindHostIndexAt(merge, next) },
        controller.signal
      )
        .then((answer) => answer.match && landRef.current(answer.match, query))
        .catch(() => {})
    },
    [activePlace, drawn, merge, query, range, search]
  )

  return merge ? { matchCount: merge.total, activeIndex: activePlace, step } : drawn
}
