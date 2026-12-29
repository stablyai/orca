import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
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
  NATIVE_CHAT_BOT_FIND_UNFOLDED_ATTRIBUTE,
  NATIVE_CHAT_FIND_FOLD_ATTRIBUTE
} from './native-chat-find-query'
import type { NativeChatFind } from './use-native-chat-find'
import {
  useNativeChatFindMatches,
  type NativeChatFindMatches
} from './use-native-chat-find-matches'
import {
  mergeNativeChatFindMatches,
  nativeChatFindDrawnRange,
  nativeChatFindEntryOf,
  nativeChatFindHostIndexAt,
  nativeChatFindPlaceOf,
  nativeChatFindSettledKey,
  type NativeChatHostFind
} from './native-chat-host-find'

/** Typing settles before the host is asked; a settled message or a scroll waits a little longer. */
const QUERY_DELAY_MS = 100
const REFRESH_DELAY_MS = 300
const TRANSCRIPT_COLUMN_SELECTOR = '[data-native-chat-transcript-column]'

/** Only a host without the method falls back for good; any other failure tries again later. */
const isUnsupported = (error: unknown): boolean =>
  error instanceof RuntimeRpcCallError && error.code === 'method_not_found'

type Landing = NativeChatFindHit & {
  query: string
  step: 'start' | 'opening' | 'revealing' | 'unfolding'
  open?: AbortController
  countFailed?: boolean
}
type DrawnRange = { from: number; to: number }
type SearchRequest = { search: NativeChatHostFind['search'] | undefined; query: string }
type SearchAnswer = {
  request: SearchRequest
  result: (NativeChatFindResult & { range: DrawnRange | undefined }) | null
}

/** Whole-chat Find: the host counts settled stored messages, the drawn transcript adds live, tool
 *  and reasoning text, and a hit outside the drawn rows is brought in before it is selected. */
export function useNativeChatHostFind({
  host,
  revealRow,
  ...drawnArgs
}: Parameters<typeof useNativeChatFindMatches>[0] & {
  host: NativeChatHostFind | null
} & Pick<NativeChatFind, 'revealRow'>): Pick<
  NativeChatFindMatches,
  'matchCount' | 'activeIndex' | 'step'
> & {
  incomplete: boolean
} {
  const { query, isVisible, rootRef, restoredQuery } = drawnArgs
  // A hidden window asks the host nothing, as a hidden pane doesn't.
  const windowShown = useSyncExternalStore(subscribeWindowParkVisibility, getWindowParkVisible)
  const search = host?.search
  const setHostAvailable = host?.setHostAvailable
  const request = useMemo(() => ({ search, query }), [search, query])
  const [unsupportedSearch, setUnsupportedSearch] = useState<{ search: SearchRequest['search'] }>()
  const active =
    !!search &&
    unsupportedSearch?.search !== search &&
    isVisible &&
    windowShown &&
    query.length > 0 &&
    !isTextSearchQueryTooLarge(query)
  const [answer, setAnswer] = useState<SearchAnswer | null>(null)
  const [hostActive, setHostActive] = useState<{ index: number; landed: boolean } | null>(null)
  const [range, setRange] = useState<DrawnRange | undefined>()
  const [drawnMatches, setDrawnMatches] = useState<readonly Range[]>([])
  const landingRef = useRef<Landing | null>(null)
  const stepRef = useRef<AbortController | null>(null)
  // A bar restored with its chat has searched already: it keeps the reader's place.
  const searchedQueryRef = useRef<string | null>(restoredQuery ?? null)
  const items = host?.items
  const itemOf = useMemo(() => new Map((items ?? []).map((item) => [item.itemId, item])), [items])
  const liveItems = host?.liveItems
  const settled = useMemo(() => (liveItems ? nativeChatFindSettledKey(liveItems) : ''), [liveItems])

  const dropLanding = (): void => {
    landingRef.current?.open?.abort()
    landingRef.current = null
  }

  // A hit is selected once its row draws: loaded rows scroll in, others replace the window first.
  const settleLanding = (matches: readonly Range[], allMatches: readonly Range[]): void => {
    const landing = landingRef.current
    // An occurrence only indexes ranges drawn with the host’s matching rule.
    if (!landing || !host || host.localFallback || landing.query !== query) {
      return
    }
    const match = allMatches.filter((part) => nativeChatFindEntryOf(part) === landing.itemId)[
      landing.occurrence
    ]
    const index = match ? matches.indexOf(match) : -1
    if (index !== -1) {
      dropLanding()
      // Until the new window is counted, keep the host index only for this selection.
      setHostActive((step) => step && { ...step, landed: true })
      drawn.select(index)
      return
    }
    if (match) {
      const fold = match.startContainer.parentElement?.closest(
        `[${NATIVE_CHAT_FIND_FOLD_ATTRIBUTE}]`
      )
      if (fold && landing.step !== 'unfolding') {
        landing.step = 'unfolding'
        fold.dispatchEvent(new Event('beforematch'))
      }
      return
    }
    if (landing.step === 'revealing' || landing.step === 'unfolding') {
      return
    }
    const failLanding = (): void => {
      dropLanding()
      if (landing.countFailed) {
        setHostAvailable?.(false, landing.query)
      }
    }
    if (itemOf.has(landing.itemId)) {
      if (rootRef.current?.querySelector(`[${NATIVE_CHAT_BOT_FIND_UNFOLDED_ATTRIBUTE}="false"]`)) {
        return
      }
      landing.step = 'revealing'
      revealRow(landing.itemId, () => {
        if (landingRef.current === landing) {
          // Keep the host position so Next can move past an unavailable row.
          failLanding()
        }
      })
    } else if (host.liveItems.some((item) => item.itemId === landing.itemId)) {
      host.returnToLive()
    } else if (landing.step === 'start') {
      landing.step = 'opening'
      const controller = new AbortController()
      landing.open = controller
      void host.openAt(landing.sequence, controller.signal).then((opened) => {
        if (!opened && landingRef.current === landing) {
          failLanding()
          setHostActive(null)
        }
      })
    }
  }
  const drawnMatchesRef = useRef<readonly Range[]>([])
  const allMatchesRef = useRef<readonly Range[]>([])
  const onSearched = (
    matches: readonly Range[],
    allMatches: readonly Range[],
    moved: boolean
  ): void => {
    if (!host) {
      return
    }
    const column = rootRef.current?.querySelector(TRANSCRIPT_COLUMN_SELECTOR)
    const next = column ? nativeChatFindDrawnRange(column, itemOf) : undefined
    setRange((current) =>
      current?.from === next?.from && current?.to === next?.to ? current : next
    )
    drawnMatchesRef.current = matches
    allMatchesRef.current = allMatches
    setDrawnMatches(matches)
    if (moved) {
      setHostActive((step) => (step?.landed ? null : step))
    }
    settleLanding(matches, allMatches)
  }
  const drawn = useNativeChatFindMatches({
    ...drawnArgs,
    foldSearchVariants: host?.foldSearchVariants,
    onSearched
  })
  // Async answers land through the latest render's view, and only for the query they answer.
  const landRef = useRef((_hit: NativeChatFindHit, _for: string) => {})
  useLayoutEffect(() => {
    landRef.current = (hit, forQuery) => {
      if (forQuery === query) {
        dropLanding()
        landingRef.current = { ...hit, query, step: 'start' }
        settleLanding(drawnMatchesRef.current, allMatchesRef.current)
      }
    }
  })

  const fail = useCallback(
    (error: unknown, signal: AbortSignal) => {
      if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        return
      }
      if (isUnsupported(error)) {
        setHostAvailable?.(false)
        setUnsupportedSearch({ search })
      } else {
        setAnswer({ request, result: null })
      }
      setHostActive(null)
    },
    [request, search, setHostAvailable]
  )
  useEffect(() => {
    // A new query, or Find stopping, drops a step or landing still on its way.
    return () => {
      stepRef.current?.abort()
      dropLanding()
      setHostActive(null)
    }
  }, [active, request])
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
            signal.throwIfAborted()
            if (first.match && drawnMatchesRef.current.length === 0) {
              setHostAvailable?.(true)
              landRef.current(first.match, query)
            }
          }
          const full = await search({ query, range, anchor: range?.from }, signal)
          signal.throwIfAborted()
          searchedQueryRef.current = query
          // A recount can finish before a step for the same query reaches its row.
          setHostActive((step) =>
            full.complete && step && !step.landed && step.index < full.totalMatches ? step : null
          )
          setAnswer({ request, result: full.complete ? { ...full, range } : null })
        })().catch((error: unknown) => fail(error, signal))
      },
      fresh ? REFRESH_DELAY_MS : QUERY_DELAY_MS
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [active, fail, search, request, query, range, settled, setHostAvailable])

  const current = active && answer?.request === request ? answer : null
  useLayoutEffect(() => {
    if (!current) {
      return
    }
    const landing = landingRef.current
    if (!current.result) {
      stepRef.current?.abort()
    }
    if (landing) {
      // Keep the first hit's matching rule until its row opens or fails.
      landing.countFailed = !current.result
    }
    if (current.result || !landing) {
      setHostAvailable?.(!!current.result, current.result ? undefined : current.request.query)
    }
  }, [current, setHostAvailable])
  const incomplete = current?.result === null
  const result = host?.localFallback ? null : current?.result
  const merge = useMemo(
    () => (result ? mergeNativeChatFindMatches(drawnMatches, result, result.range, itemOf) : null),
    [drawnMatches, result, itemOf]
  )
  const drawnPlace =
    merge && drawn.activeIndex >= 0 ? (merge.positions[drawn.activeIndex] ?? -1) : -1

  const pendingIndex = hostActive?.landed && drawnPlace >= 0 ? undefined : hostActive?.index

  const step = useCallback(
    (direction: 1 | -1) => {
      if (!merge || !search || !current) {
        drawn.step(direction)
        return
      }
      const { total, positions } = merge
      if (total === 0) {
        return
      }
      const activePlace =
        pendingIndex === undefined ? drawnPlace : nativeChatFindPlaceOf(merge, pendingIndex)
      const next =
        activePlace < 0
          ? direction > 0
            ? 0
            : total - 1
          : (activePlace + direction + total) % total
      // After a scroll, the selected row can be drawn before the host can place it.
      const adjacent = drawn.activeIndex + direction
      const index =
        activePlace < 0 && drawn.activeIndex >= 0 && positions[adjacent] !== undefined
          ? adjacent
          : positions.indexOf(next)
      stepRef.current?.abort()
      dropLanding()
      if (index !== -1) {
        setHostActive(null)
        drawn.select(index)
        return
      }
      const hostIndex = nativeChatFindHostIndexAt(merge, next)
      setHostActive({ index: hostIndex, landed: false })
      const controller = new AbortController()
      stepRef.current = controller
      const incompleteStep = (): void => {
        // Only the answer that supplied this index can be invalidated by it.
        setAnswer((latest) => (latest === current ? { request, result: null } : latest))
        setHostActive(null)
      }
      void search({ query, range, index: hostIndex }, controller.signal)
        .then((answer) => {
          if (!controller.signal.aborted) {
            if (!answer.complete) {
              incompleteStep()
            } else if (answer.match) {
              // This step can place the new window's tool and file hits before its recount.
              if (range !== current.result?.range) {
                setAnswer((latest) =>
                  latest === current ? { request, result: { ...answer, range } } : latest
                )
              }
              landRef.current(answer.match, query)
            } else {
              setHostActive(null)
            }
          }
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            if (error instanceof Error && error.name === 'AbortError') {
              setHostActive(null)
            } else {
              incompleteStep()
            }
          }
        })
    },
    [current, drawn, drawnPlace, merge, pendingIndex, query, range, request, search]
  )

  if (!merge || !result) {
    return { ...drawn, incomplete }
  }
  // Step through every hit, but don't renumber stored matches as tools and files scroll in and out.
  const stored = result.totalMatches
  return {
    matchCount: stored || merge.total,
    activeIndex:
      pendingIndex ?? (stored ? nativeChatFindHostIndexAt(merge, drawnPlace) : drawnPlace),
    step,
    incomplete
  }
}
