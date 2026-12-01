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
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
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

type Landing = NativeChatFindHit & { query: string; step: 'start' | 'opening' | 'revealing' }
type Range2 = { from: number; to: number }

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
  const { query, isVisible, rootRef } = drawnArgs
  // A hidden window asks the host nothing, as a hidden pane doesn't.
  const windowShown = useSyncExternalStore(subscribeWindowParkVisibility, getWindowParkVisible)
  const [failed, setFailed] = useState(false)
  const active = host !== null && !failed && isVisible && windowShown && query.length > 0
  const [result, setResult] = useState<(NativeChatFindResult & { query: string }) | null>(null)
  const [hostActive, setHostActive] = useState<{ query: string; place: number } | null>(null)
  const [range, setRange] = useState<Range2 | undefined>()
  const [drawnMatches, setDrawnMatches] = useState<readonly Range[]>([])
  const landingRef = useRef<Landing | null>(null)
  const stepRef = useRef<AbortController | null>(null)
  const resultQueryRef = useRef<string | null>(null)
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
    if (inRow.length > 0) {
      landingRef.current = null
      setHostActive(null)
      // The drawn row decides: a host count off by one for this row still lands on its match.
      drawn.select(inRow[Math.min(landing.occurrence, inRow.length - 1)])
      return
    }
    if (landing.step === 'revealing') {
      return
    }
    if (sequenceOf.has(landing.itemId)) {
      landing.step = 'revealing'
      revealRow(landing.itemId)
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
  // Async answers land through the latest render's view of the transcript.
  const landRef = useRef((_hit: NativeChatFindHit) => {})
  const drawnMatchesRef = useRef(drawnMatches)
  useLayoutEffect(() => {
    drawnMatchesRef.current = drawnMatches
    landRef.current = (hit) => {
      landingRef.current = { ...hit, query, step: 'start' }
      settleLanding(drawnMatches)
    }
  })

  const search = host?.search
  useEffect(() => {
    if (!active || !search) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const fresh = resultQueryRef.current === query
    const timer = setTimeout(
      () => {
        void (async () => {
          // First the anchor's nearest hit, so a far match shows before the whole chat is counted.
          if (!fresh) {
            const first = await search({ query, anchor: range?.from, firstOnly: true }, signal)
            if (first.match && drawnMatchesRef.current.length === 0) {
              landRef.current(first.match)
            }
          }
          const full = await search({ query, range, anchor: range?.from }, signal)
          resultQueryRef.current = query
          setResult({ ...full, query })
        })().catch(() => {
          // An older host has no whole-chat Find: the drawn transcript's Find stands alone.
          if (!signal.aborted) {
            setFailed(true)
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

  useEffect(() => () => stepRef.current?.abort(), [])

  const merge = useMemo(
    () =>
      active && result?.query === query ? mergeNativeChatFindMatches(drawnMatches, result) : null,
    [active, drawnMatches, query, result]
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
      if (index !== -1) {
        landingRef.current = null
        setHostActive(null)
        drawn.select(index)
        return
      }
      setHostActive({ query, place: next })
      stepRef.current?.abort()
      const controller = new AbortController()
      stepRef.current = controller
      void search(
        { query, range, index: nativeChatFindHostIndexAt(merge, next) },
        controller.signal
      )
        .then((answer) => answer.match && landRef.current(answer.match))
        .catch(() => {})
    },
    [activePlace, drawn, merge, query, range, search]
  )

  return merge ? { matchCount: merge.total, activeIndex: activePlace, step } : drawn
}
