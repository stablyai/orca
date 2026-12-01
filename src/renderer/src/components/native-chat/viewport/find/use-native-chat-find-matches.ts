import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNativeChatViewRef } from '../../pane/ownership/native-chat-view-memory'
import { keptMatchIndex, keptMatchOf, type KeptMatch } from './native-chat-find-kept-match'
import {
  createDomTextSearchHighlights,
  findDomTextSearchRanges,
  type DomTextSearchInstance
} from '@/lib/text-search/dom-text-search-highlights'
import {
  anchorOf,
  firstVisibleMatch,
  survivingMatchIndex,
  type MatchAnchor
} from './native-chat-find-match-position'
import type { NativeChatFindTarget } from './use-native-chat-host-find'
import { useNativeChatFindJump } from './use-native-chat-find-jump'
import {
  isNativeChatFindExtraRange,
  type NativeChatFindExtraTarget
} from './native-chat-find-target'
export type { NativeChatFindExtraTarget }
import {
  isNativeChatFindTextGrowth,
  nativeChatFindVisibleTextScope,
  nodeHoldsNativeChatFindMatch
} from './native-chat-find-dom-scope'
import { nativeChatFindGeometry } from './native-chat-find-visibility'

// Must match the ::highlight() selectors in native-chat-find.css.
const chatFindHighlights = createDomTextSearchHighlights({
  match: 'native-chat-find-match',
  active: 'native-chat-find-active-match'
})
const TRANSCRIPT_COLUMN_SELECTOR = '[data-native-chat-transcript-column]'
const TRANSCRIPT_SCROLL_SELECTOR = '[data-native-chat-scroll]'
const TEXT_GROWTH_SEARCH_DELAY_MS = 120

export type NativeChatFindMatches = {
  matchCount: number
  /** Visible DOM matches outside host-searched message prose (e.g. expanded tool or reasoning rows). */
  extraMatchCount: number
  /** -1 when there is no match. */
  activeIndex: number
  step: (direction: 1 | -1) => void
}

export function useNativeChatFindMatches({
  rootRef,
  barRef,
  query,
  isVisible,
  revealMatch,
  restoredQuery = null,
  target,
  extraTarget,
  hostTotalMatches,
  revealEntry
}: {
  rootRef: React.RefObject<HTMLDivElement | null>
  barRef: React.RefObject<HTMLElement | null>
  query: string
  isVisible: boolean
  revealMatch: (match: Range) => void
  /** The query a restored bar came back with: already searched, so it reveals nothing on its own. */
  restoredQuery?: string | null
  /** Set when the host counts and selects matches: highlight its match, drawing its row first.
   *  Undefined when matches are what the page draws. */
  target?: NativeChatFindTarget | null
  /** Active visible extra match (expanded tool or reasoning row) when host Find is active. */
  extraTarget?: NativeChatFindExtraTarget | null
  /** Saved host match count; when 0, unsaved streaming prose remains findable via extraMatches. */
  hostTotalMatches?: number
  revealEntry?: (entryId: string, sequence?: number) => (() => void) | null
}): NativeChatFindMatches {
  const [instance] = useState<DomTextSearchInstance>(() => ({}))
  const [matchCount, setMatchCount] = useState(0)
  const [extraMatchCount, setExtraMatchCount] = useState(0)
  const [activeIndex, setActiveIndex] = useState(-1)
  const matchesRef = useRef<readonly Range[]>([])
  const extraMatchesRef = useRef<readonly Range[]>([])
  const foundRef = useRef<readonly Range[]>([])
  const revealedExtraRef = useRef(-1)
  const activeIndexRef = useRef(-1)
  const anchorRef = useRef<MatchAnchor | null>(null)
  const searchedQueryRef = useRef<string | null>(restoredQuery)
  // Text nodes holding a match: React rewrites a growing node whole, which collapses its ranges.
  const matchNodesRef = useRef<ReadonlySet<Node>>(new Set())
  // Kept with the chat tab, so a chat switched back to resumes Next/Previous from the match it left on.
  const keptRef = useNativeChatViewRef<KeptMatch | null>('find-active', null)
  // Until its row draws, a remount shows what's on screen without replacing the kept match; a step or new query ends it.
  const resumingRef = useRef(true)
  const activate = useCallback(
    (matches: readonly Range[], index: number) => {
      activeIndexRef.current = index
      anchorRef.current = anchorOf(matches[index])
      if (index >= 0 && searchedQueryRef.current && !resumingRef.current) {
        keptRef.current = keptMatchOf(matches, index, searchedQueryRef.current)
      }
      chatFindHighlights.setActive(instance, matches[index])
      setActiveIndex(index)
    },
    [instance, keptRef]
  )

  const showTarget = useNativeChatFindJump({
    target: extraTarget && extraMatchCount > 0 ? null : target,
    isVisible,
    activate,
    revealEntry,
    revealMatch
  })
  const showHostOrExtra = useCallback(
    (
      column: Element | null,
      matches: readonly Range[],
      found: readonly Range[],
      extras: readonly Range[],
      activeExtra: NativeChatFindExtraTarget | null | undefined
    ) => {
      if (activeExtra && extras.length > 0) {
        const range = extras[Math.min(activeExtra.index, extras.length - 1)]
        const index = range ? matches.indexOf(range) : -1
        activate(matches, index)
        if (
          range &&
          !activeExtra.restoreOnly &&
          revealedExtraRef.current !== activeExtra.navigationId
        ) {
          revealedExtraRef.current = activeExtra.navigationId
          revealMatch(range)
        }
        return
      }
      showTarget(column, matches, found)
    },
    [activate, revealMatch, showTarget]
  )
  const hostSelection = useRef({ target, extraTarget, hostTotalMatches, showHostOrExtra })
  useLayoutEffect(() => {
    hostSelection.current = { target, extraTarget, hostTotalMatches, showHostOrExtra }
  }, [extraTarget, hostTotalMatches, showHostOrExtra, target])
  useEffect(() => {
    if (isVisible && target !== undefined && searchedQueryRef.current === query) {
      showHostOrExtra(
        rootRef.current?.querySelector(TRANSCRIPT_COLUMN_SELECTOR) ?? null,
        matchesRef.current,
        foundRef.current,
        extraMatchesRef.current,
        extraTarget
      )
    }
  }, [extraTarget, isVisible, query, rootRef, showHostOrExtra, target])

  const search = useCallback(() => {
    const root = rootRef.current
    const column = root?.querySelector<HTMLElement>(TRANSCRIPT_COLUMN_SELECTOR)
    const scroller = root?.querySelector(TRANSCRIPT_SCROLL_SELECTOR) ?? null
    const found = column
      ? findDomTextSearchRanges(
          column,
          query,
          nativeChatFindVisibleTextScope([...matchesRef.current])
        )
      : []
    const geometry = scroller ? nativeChatFindGeometry(scroller) : null
    const matches = geometry ? found.filter((match) => !geometry.clippedAway(match)) : found
    const includeUnsavedStreaming = hostSelection.current.hostTotalMatches === 0
    const extraMatches =
      hostSelection.current.target !== undefined
        ? matches.filter((match) => isNativeChatFindExtraRange(match, includeUnsavedStreaming))
        : []
    foundRef.current = found
    const newQuery = searchedQueryRef.current !== query
    if (newQuery) {
      revealedExtraRef.current = -1
    }
    searchedQueryRef.current = query
    matchesRef.current = matches
    extraMatchesRef.current = extraMatches
    matchNodesRef.current = new Set(matches.flatMap((m) => [m.startContainer, m.endContainer]))
    chatFindHighlights.setMatches(instance, matches)
    setMatchCount(matches.length)
    setExtraMatchCount(extraMatches.length)
    if (hostSelection.current.target !== undefined) {
      hostSelection.current.showHostOrExtra(
        column ?? null,
        matches,
        found,
        extraMatches,
        hostSelection.current.extraTarget
      )
      return
    }
    const kept = keptRef.current
    resumingRef.current = resumingRef.current && !newQuery && kept?.query === query
    const keptIndex = resumingRef.current && kept ? keptMatchIndex(matches, kept) : -1
    if (keptIndex !== -1) {
      resumingRef.current = false
      activate(matches, keptIndex)
      return
    }
    const anchor = anchorRef.current
    if (!newQuery && matches.length > 0 && anchor?.node.isConnected) {
      activate(matches, survivingMatchIndex(matches, anchor))
      return
    }
    // A new query, or the active match's row scrolled out of the window: start from what is on screen.
    const bar = barRef.current?.getBoundingClientRect() ?? null
    const first = firstVisibleMatch(matches, scroller, bar)
    activate(matches, first.index)
    if (newQuery && first.index !== -1 && !first.inView) {
      revealMatch(matches[first.index])
    }
  }, [activate, barRef, instance, keptRef, query, revealMatch, rootRef])

  const hostMode = target !== undefined
  const hostZeroMatches = hostTotalMatches === 0
  useEffect(() => {
    const root = rootRef.current
    if (!isVisible || !root) {
      return
    }
    search()
    if (!query || typeof MutationObserver === 'undefined') {
      return
    }
    let frame: number | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const cancelScheduled = (): void => {
      if (frame !== null) {
        cancelAnimationFrame(frame)
        frame = null
      }
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }
    const runSearch = (): void => {
      cancelScheduled()
      search()
    }
    let column = root.querySelector(TRANSCRIPT_COLUMN_SELECTOR)
    const observer = new MutationObserver((records) => {
      const current = root.querySelector(TRANSCRIPT_COLUMN_SELECTOR)
      const changed = records.filter((record) => current?.contains(record.target))
      const replaced = current !== column
      column = current
      if (!replaced && changed.length === 0) {
        return
      }
      // Refresh mounted/opened rows and collapsed match ranges before paint; unrelated streaming growth may wait.
      const now =
        replaced ||
        changed.some(
          (record) =>
            !isNativeChatFindTextGrowth(record) ||
            matchNodesRef.current.has(record.target) ||
            Array.from(record.removedNodes).some((node) =>
              nodeHoldsNativeChatFindMatch(node, matchNodesRef.current)
            )
        )
      if (now) {
        if (frame == null) {
          frame = requestAnimationFrame(runSearch)
        }
      } else {
        if (timer == null) {
          timer = setTimeout(runSearch, TEXT_GROWTH_SEARCH_DELAY_MS)
        }
      }
    })
    // A disclosure opens with a height animation (not a mutation): what it cut off at first shows at its end.
    const onAnimationEnd = (event: Event): void => {
      if (event.target instanceof Node && column?.contains(event.target)) {
        if (frame == null) {
          frame = requestAnimationFrame(runSearch)
        }
      }
    }
    root.addEventListener('animationend', onAnimationEnd)
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      // Disclosures; row positioning writes `style` on every scroll and is not a content change.
      attributeFilter: ['hidden', 'open', 'data-state', 'data-native-chat-user-message-folded']
    })
    return () => {
      observer.disconnect()
      root.removeEventListener('animationend', onAnimationEnd)
      cancelScheduled()
    }
  }, [hostMode, hostZeroMatches, isVisible, query, rootRef, search])

  useEffect(() => () => chatFindHighlights.clear(instance), [instance])

  const step = useCallback(
    (direction: 1 | -1) => {
      // A row that unmounted since the last search leaves collapsed ranges: refresh first.
      if (matchesRef.current.some((match) => match.collapsed)) {
        search()
      }
      const matches = matchesRef.current
      if (matches.length === 0) {
        return
      }
      const current = activeIndexRef.current
      const index =
        current < 0
          ? direction > 0
            ? 0
            : matches.length - 1
          : (current + direction + matches.length) % matches.length
      resumingRef.current = false
      activate(matches, index)
      revealMatch(matches[index])
    },
    [activate, revealMatch, search]
  )

  return { matchCount, extraMatchCount, activeIndex, step }
}
