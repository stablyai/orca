import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatFindHit,
  NativeChatFindResult
} from '../../../../../../shared/native-chat/find/native-chat-session-find'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import type { NativeChatFindMatches } from './use-native-chat-find-matches'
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

type Landing = NativeChatFindHit & { step: 'start' | 'opening' | 'revealing' }

/** Whole-chat Find: the host counts settled stored messages, the drawn transcript adds live, tool
 *  and reasoning text, and a hit outside the drawn rows is brought in before it is selected. */
export function useNativeChatHostFind({
  host,
  query,
  isVisible,
  rootRef,
  dom,
  revealRow
}: {
  host: NativeChatHostFind | null
  query: string
  isVisible: boolean
  rootRef: React.RefObject<HTMLElement | null>
  dom: NativeChatFindMatches
  revealRow: (messageId: string) => void
}): Pick<NativeChatFindMatches, 'matchCount' | 'activeIndex' | 'step'> {
  // A hidden window asks the host nothing, as a hidden pane doesn't.
  const windowShown = useSyncExternalStore(subscribeWindowParkVisibility, getWindowParkVisible)
  const [failed, setFailed] = useState(false)
  const active = host !== null && !failed && isVisible && windowShown && query.length > 0
  const [result, setResult] = useState<(NativeChatFindResult & { query: string }) | null>(null)
  const [hostActive, setHostActive] = useState(-1)
  const [range, setRange] = useState<{ from: number; to: number } | undefined>()
  const landingRef = useRef<Landing | null>(null)
  const stepRef = useRef<AbortController | null>(null)
  const items = host?.items
  const sequenceOf = useMemo(
    () => new Map((items ?? []).map((item) => [item.itemId, item.sequence])),
    [items]
  )
  const liveItems = host?.liveItems
  const settled = useMemo(() => (liveItems ? settledKey(liveItems) : ''), [liveItems])

  const { version, matches, select } = dom
  useEffect(() => {
    const column = rootRef.current?.querySelector(TRANSCRIPT_COLUMN_SELECTOR)
    const next = column ? nativeChatFindDrawnRange(column, sequenceOf) : undefined
    setRange((current) =>
      current?.from === next?.from && current?.to === next?.to ? current : next
    )
  }, [rootRef, sequenceOf, version])

  const selectDrawn = useCallback(
    (index: number) => {
      landingRef.current = null
      setHostActive(-1)
      select(index)
    },
    [select]
  )

  // A hit is selected once its row draws: loaded rows scroll in, others replace the window first.
  const settleLanding = useCallback(() => {
    const landing = landingRef.current
    if (!landing || !host) {
      return
    }
    const inRow = matches().flatMap((match, index) =>
      nativeChatFindEntryOf(match) === landing.itemId ? [index] : []
    )
    if (inRow.length > 0) {
      // The drawn row decides: a host count off by one for this row still lands on its match.
      selectDrawn(inRow[Math.min(landing.occurrence, inRow.length - 1)])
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
  }, [host, matches, revealRow, selectDrawn, sequenceOf])
  useEffect(settleLanding, [settleLanding, version])

  const land = useCallback(
    (hit: NativeChatFindHit) => {
      landingRef.current = { ...hit, step: 'start' }
      settleLanding()
    },
    [settleLanding]
  )

  useEffect(() => {
    landingRef.current = null
    setHostActive(-1)
  }, [query])

  const fresh = result?.query === query
  const search = host?.search
  useEffect(() => {
    if (!active || !search) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(
      () => {
        void (async () => {
          // First the anchor's nearest hit, so a far match shows before the whole chat is counted.
          if (!fresh) {
            const first = await search({ query, anchor: range?.from, firstOnly: true }, signal)
            if (first.match && matches().length === 0) {
              land(first.match)
            }
          }
          const full = await search({ query, range, anchor: range?.from }, signal)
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
    // `fresh` is read at schedule time; a result landing must not ask again.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [active, search, query, range, settled])

  useEffect(() => () => stepRef.current?.abort(), [])

  const merge = useMemo(
    () => (active && result && fresh ? mergeNativeChatFindMatches(matches(), result) : null),
    // `version` stands for the drawn matches `matches()` reads.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [active, fresh, result, version]
  )

  const step = useCallback(
    (direction: 1 | -1) => {
      if (!merge || !host) {
        dom.step(direction)
        return
      }
      const { total, positions } = merge
      if (total === 0) {
        return
      }
      const current = hostActive >= 0 ? hostActive : (positions[dom.activeIndex] ?? -1)
      const next =
        current < 0 ? (direction > 0 ? 0 : total - 1) : (current + direction + total) % total
      const drawn = positions.indexOf(next)
      if (drawn !== -1) {
        selectDrawn(drawn)
        return
      }
      setHostActive(next)
      stepRef.current?.abort()
      const controller = new AbortController()
      stepRef.current = controller
      const index = nativeChatFindHostIndexAt(merge, next)
      void host
        .search({ query, range, index }, controller.signal)
        .then((answer) => answer.match && land(answer.match))
        .catch(() => {})
    },
    [dom, host, hostActive, land, merge, query, range, selectDrawn]
  )

  if (!merge) {
    return dom
  }
  const drawnActive = dom.activeIndex >= 0 ? (merge.positions[dom.activeIndex] ?? -1) : -1
  return {
    matchCount: merge.total,
    activeIndex: hostActive >= 0 ? hostActive : drawnActive,
    step
  }
}
