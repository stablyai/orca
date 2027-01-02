import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import {
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import type {
  NativeChatFindEntry,
  NativeChatFindHit,
  NativeChatFindResult
} from '#shared/native-chat/find/native-chat-session-find'
import { isTextSearchQueryTooLarge } from '#shared/text-search/text-match-ranges'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import {
  NATIVE_CHAT_BOT_FIND_UNFOLDED_ATTRIBUTE,
  NATIVE_CHAT_FIND_FOLD_ATTRIBUTE,
  NativeChatCancelFindLanding
} from './native-chat-find-query'
import { useLiveJournalItems } from '../../session/structured/read/streamed-reply-hold'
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
const isUnsupported = (error: unknown): boolean => isMethodMissing(error, HOSTS_BEFORE.v1_4_288)

type Landing = NativeChatFindHit & {
  query: string
  step: 'start' | 'extending' | 'opening' | 'revealing' | 'unfolding'
  open?: AbortController
  countFailed?: boolean
}

function startLanding(
  landingRef: RefObject<Landing | null>,
  hit: NativeChatFindHit,
  query: string,
  host: NativeChatHostFind | null,
  settle: () => void
): void {
  const landing: Landing = { ...hit, query, step: 'start' }
  landingRef.current = landing
  if (
    !host ||
    hit.itemId !== host.windowEnd ||
    host.windowEndIsFixed ||
    hit.contextBefore === undefined
  ) {
    settle()
    return
  }
  // A match already at the bottom of an older page still needs its reply.
  landing.step = 'extending'
  landing.open = new AbortController()
  void host.openAt(hit, landing.open.signal).then((opened) => {
    if (landingRef.current === landing) {
      landing.step = 'opening'
      // A new page brings new ranges. A failed read can still select the existing match.
      if (!opened) {
        settle()
      }
    }
  })
}

/** The host's hit for a drawn match that ends an older page, whose replies are not drawn yet. */
function hitAtPageEnd(
  match: Range,
  pageEnd: string | undefined,
  result: NativeChatFindResult | null,
  index: number
): NativeChatFindHit | null {
  if (!pageEnd || nativeChatFindEntryOf(match) !== pageEnd) {
    return null
  }
  const entry = result?.covered.find((row) => row.itemId === pageEnd)
  return entry?.contextBefore === undefined
    ? null
    : { ...entry, index, occurrence: index - entry.startIndex }
}

type DrawnRange = { from: number; to: number }
type SearchRequest = { search: NativeChatHostFind['search'] | undefined; query: string }
type SearchAnswer = {
  request: SearchRequest
  result: (NativeChatFindResult & { range: DrawnRange | undefined }) | null
  landed?: NativeChatFindEntry
}

function inRange(sequence: number, range: DrawnRange | undefined): boolean {
  return !!range && range.from <= sequence && sequence <= range.to
}

// The host gave this row's index before the new window's count. Include its still-folded hits.
function withLandedRow(
  answer: SearchAnswer | null,
  request: SearchRequest,
  hit: NativeChatFindHit,
  count: number
): SearchAnswer | null {
  if (
    answer?.request !== request ||
    !answer.result ||
    hit.index < 0 ||
    inRange(hit.sequence, answer.result.range)
  ) {
    return answer
  }
  const { itemId, sequence } = hit
  return { ...answer, landed: { itemId, sequence, startIndex: hit.index - hit.occurrence, count } }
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
  searching: boolean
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
  const [hostActive, setHostActive] = useState<{ request: SearchRequest; index: number } | null>(
    null
  )
  const [range, setRange] = useState<DrawnRange | undefined>()
  const [drawnMatches, setDrawnMatches] = useState<readonly Range[]>([])
  const landingRef = useRef<Landing | null>(null)
  const stepRef = useRef<AbortController | null>(null)
  // A bar restored with its chat has searched already: it keeps the reader's place.
  const searchedQueryRef = useRef<string | null>(restoredQuery ?? null)
  const items = host?.items
  const itemOf = useMemo(() => new Map((items ?? []).map((item) => [item.itemId, item])), [items])
  const liveItems = useLiveJournalItems(host?.liveRead) ?? host?.liveItems
  const windowEnd = host?.windowEnd
  const extendableEnd = host?.windowEndIsFixed ? undefined : windowEnd
  const settled = useMemo(() => (liveItems ? nativeChatFindSettledKey(liveItems) : ''), [liveItems])

  const dropLanding = (): void => {
    landingRef.current?.open?.abort()
    landingRef.current = null
  }

  const cancelFind = useContext(NativeChatCancelFindLanding)
  useLayoutEffect(() => {
    if (!cancelFind || !active) {
      return
    }
    return cancelFind.register(() => {
      // Still count results, but a pending first hit must not replace the reader's new page.
      searchedQueryRef.current = query
      stepRef.current?.abort()
      dropLanding()
      setHostActive(null)
    })
  }, [active, cancelFind, query])

  // A hit is selected once its row draws: loaded rows scroll in, others replace the window first.
  const settleLanding = (matches: readonly Range[], allMatches: readonly Range[]): void => {
    const landing = landingRef.current
    // An occurrence only indexes ranges drawn with the host’s matching rule.
    if (!landing || !host || host.localFallback || landing.query !== query) {
      return
    }
    if (landing.step === 'extending') {
      return
    }
    const row = allMatches.filter((part) => nativeChatFindEntryOf(part) === landing.itemId)
    const match = row[landing.occurrence]
    const index = match ? matches.indexOf(match) : -1
    if (index !== -1) {
      dropLanding()
      setHostActive(null)
      setAnswer((latest) => withLandedRow(latest, request, landing, row.length))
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
      void host.openAt(landing, controller.signal).then((opened) => {
        if (!opened && landingRef.current === landing) {
          failLanding()
          setHostActive(null)
        }
      })
    }
  }
  const drawnMatchesRef = useRef<readonly Range[]>([])
  const allMatchesRef = useRef<readonly Range[]>([])
  const onSearched = (matches: readonly Range[], allMatches: readonly Range[]): void => {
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
    // A hit in the live tail switches us back at 'start'. A reader's jump cancels pending Find work.
    if (!windowEnd && landingRef.current?.step !== 'start') {
      stepRef.current?.abort()
      dropLanding()
      setHostActive(null)
    }
  }, [windowEnd])
  useLayoutEffect(() => {
    landRef.current = (hit, forQuery) => {
      if (forQuery === query) {
        dropLanding()
        startLanding(landingRef, hit, query, host, () =>
          settleLanding(drawnMatchesRef.current, allMatchesRef.current)
        )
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
            if (
              first.match &&
              searchedQueryRef.current !== query &&
              drawnMatchesRef.current.length === 0
            ) {
              setHostAvailable?.(true)
              landRef.current(first.match, query)
            }
          }
          const full = await search({ query, range, anchor: range?.from }, signal)
          signal.throwIfAborted()
          searchedQueryRef.current = query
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
      setHostActive(null)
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
  // No answer yet for this query: the host count is still on its way.
  const searching = active && current === null
  const result = host?.localFallback ? null : current?.result
  const hit = current?.landed
  const landed = hit && inRange(hit.sequence, range) ? hit : undefined
  const merge = useMemo(
    () =>
      result
        ? mergeNativeChatFindMatches(drawnMatches, result, result.range, itemOf, landed)
        : null,
    [drawnMatches, result, itemOf, landed]
  )
  const hostCount = result?.totalMatches ?? 0
  const pendingPlace =
    merge && hostActive?.request === request && hostActive.index < hostCount
      ? nativeChatFindPlaceOf(merge, hostActive.index)
      : -1
  const drawnPlace =
    merge && drawn.activeIndex >= 0 ? (merge.positions[drawn.activeIndex] ?? -1) : -1
  const activePlace = pendingPlace >= 0 ? pendingPlace : drawnPlace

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
      const next =
        activePlace < 0
          ? direction > 0
            ? 0
            : total - 1
          : (activePlace + direction + total) % total
      const index = positions.indexOf(next)
      stepRef.current?.abort()
      dropLanding()
      if (index !== -1) {
        const hit = hitAtPageEnd(
          drawnMatches[index],
          extendableEnd,
          current.result,
          nativeChatFindHostIndexAt(merge, next)
        )
        if (hit) {
          setHostActive({ request, index: hit.index })
          landRef.current(hit, query)
          return
        }
        setHostActive(null)
        drawn.select(index)
        return
      }
      const hostIndex = nativeChatFindHostIndexAt(merge, next)
      setHostActive({ request, index: hostIndex })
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
    [activePlace, current, drawn, drawnMatches, extendableEnd, merge, query, range, request, search]
  )

  if (!merge) {
    return { ...drawn, incomplete, searching }
  }
  // Drawn-only hits keep the preceding message number, unless they're the only matches.
  return {
    matchCount: hostCount || merge.total,
    activeIndex: hostCount ? nativeChatFindHostIndexAt(merge, activePlace + 1) - 1 : activePlace,
    step,
    incomplete,
    searching
  }
}
