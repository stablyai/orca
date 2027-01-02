import type { FindFoldMode } from '#shared/locale-lowercase-index'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNativeChatViewRef } from '../../pane/ownership/native-chat-view-memory'
import {
  anchorOf,
  keptMatchIndex,
  keptMatchOf,
  survivingMatchIndex,
  type KeptMatch,
  type MatchAnchor
} from './native-chat-find-kept-match'
import {
  createDomTextSearchHighlights,
  findDomTextSearchRanges,
  releaseDomTextSearchRanges,
  type DomTextSearchInstance
} from '@/lib/text-search/dom-text-search-highlights'
import {
  nativeChatFindGeometry,
  visibleTextScope,
  WORD_GROUP_SELECTOR
} from './native-chat-find-visibility'
import {
  NATIVE_CHAT_BOT_FIND_UNFOLDED_ATTRIBUTE,
  NATIVE_CHAT_FIND_FOLD_ATTRIBUTE,
  nativeChatFindQuery
} from './native-chat-find-query'

// Must match the ::highlight() selectors in native-chat-find.css.
const chatFindHighlights = createDomTextSearchHighlights({
  match: 'native-chat-find-match',
  active: 'native-chat-find-active-match'
})

const TRANSCRIPT_COLUMN_SELECTOR = '[data-native-chat-transcript-column]'
const TRANSCRIPT_SCROLL_SELECTOR = '[data-native-chat-scroll]'
/** Streamed text with no match in it grows every frame; re-searching it this often is plenty. */
const TEXT_GROWTH_SEARCH_DELAY_MS = 120

function isTextGrowth(record: MutationRecord): boolean {
  return (
    record.type === 'characterData' ||
    (record.type === 'childList' &&
      record.target instanceof Element &&
      record.target.matches(WORD_GROUP_SELECTOR))
  )
}

function holdsMatch(node: Node, matchNodes: ReadonlySet<Node>): boolean {
  return (
    matchNodes.has(node) ||
    Array.from(node.childNodes).some((child) => holdsMatch(child, matchNodes))
  )
}

function firstVisibleMatch(
  matches: readonly Range[],
  scroller: Element | null,
  bar: DOMRectReadOnly | null
): { index: number; inView: boolean } {
  if (matches.length === 0) {
    return { index: -1, inView: false }
  }
  if (!scroller) {
    return { index: 0, inView: false }
  }
  const geometry = nativeChatFindGeometry(scroller)
  const viewTop = scroller.getBoundingClientRect().top
  let below = -1
  // Limit both the hits and the text measured between them in a sparsely matched log.
  const batchSize = 128
  const maxBatchChars = 8192
  let span: Range | undefined
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index]
    const rect = match.getBoundingClientRect()
    if (rect.bottom < viewTop) {
      const last = matches[index + batchSize - 1]
      if (
        index % batchSize === 0 &&
        rect.width > 0 &&
        last?.endContainer === match.startContainer &&
        last.endOffset - match.startOffset <= maxBatchChars
      ) {
        span ??= match.cloneRange()
        span.setStart(match.startContainer, match.startOffset)
        span.setEnd(last.endContainer, last.endOffset)
        // Check every fragment of the span. A single bounding box can omit zero-width hits.
        const boxes = span.getClientRects()
        if (boxes.length && Array.from(boxes).every((box) => box.bottom < viewTop)) {
          index += batchSize - 1
        }
      }
      continue
    }
    if (geometry.inView(match, bar)) {
      return { index, inView: true }
    }
    if (below === -1 && rect.top >= viewTop) {
      below = index
    }
  }
  return { index: below === -1 ? matches.length - 1 : below, inView: false }
}

function observeFindResize(
  root: HTMLElement | null,
  bar: HTMLElement | null,
  activeMatch: () => Range | undefined,
  keepVisible: React.RefObject<boolean>,
  revealMatch: (match: Range) => void
): (() => void) | undefined {
  const transcript = root?.querySelector(TRANSCRIPT_SCROLL_SELECTOR)
  if (!root || !bar || !transcript || typeof ResizeObserver === 'undefined') {
    return
  }
  let width = root.clientWidth
  let height = root.clientHeight
  const suspend = (): void => {
    // Zoom can dispatch a scroll before the resize observer sees the new pane size.
    if (width === root.clientWidth && height === root.clientHeight) {
      keepVisible.current = false
    }
  }
  // Don't pull the reader back mid-gesture. Recheck just once when scrolling settles.
  const rememberVisibility = (): void => {
    transcript.addEventListener('scroll', suspend, { capture: true, once: true })
    const match = activeMatch()
    keepVisible.current =
      !!match &&
      !match.collapsed &&
      nativeChatFindGeometry(transcript).inView(match, bar.getBoundingClientRect())
  }
  rememberVisibility()
  const resize = new ResizeObserver(() => {
    width = root.clientWidth
    height = root.clientHeight
    const match = activeMatch()
    if (keepVisible.current && match && !match.collapsed) {
      revealMatch(match)
    }
  })
  resize.observe(root)
  // The input scales with chat text even when the pane's size stays fixed.
  resize.observe(bar.querySelector('input') ?? bar)
  transcript.addEventListener('scrollend', rememberVisibility, true)
  return () => {
    resize.disconnect()
    transcript.removeEventListener('scroll', suspend, true)
    transcript.removeEventListener('scrollend', rememberVisibility, true)
  }
}

export type NativeChatFindMatches = {
  matchCount: number
  /** -1 when there is no match. */
  activeIndex: number
  step: (direction: 1 | -1) => void
  /** Makes this drawn match the active one and brings it into view. */
  select: (index: number) => void
}

export function useNativeChatFindMatches({
  rootRef,
  barRef,
  query: inputQuery,
  isVisible,
  revealMatch,
  restoredQuery = null,
  foldSearchVariants = 'turkish-i',
  onSearched
}: {
  rootRef: React.RefObject<HTMLDivElement | null>
  barRef: React.RefObject<HTMLElement | null>
  query: string
  isVisible: boolean
  revealMatch: (match: Range) => void
  /** The query a restored bar came back with: already searched, so it reveals nothing on its own. */
  restoredQuery?: string | null
  /** Match the host's casing, quotes and final sigma. */
  foldSearchVariants?: FindFoldMode
  /** After each search, with its matches: a caller picks its own match among them. */
  onSearched?: (matches: readonly Range[], allMatches: readonly Range[]) => void
}): NativeChatFindMatches {
  const query = nativeChatFindQuery(inputQuery)
  const [instance] = useState<DomTextSearchInstance>(() => ({}))
  const [matchCount, setMatchCount] = useState(0)
  const [activeIndex, setActiveIndex] = useState(-1)
  const matchesRef = useRef<readonly Range[]>([])
  const allMatchesRef = useRef<readonly Range[]>([])
  const activeIndexRef = useRef(-1)
  const keepVisibleRef = useRef(false)
  const anchorRef = useRef<MatchAnchor | null>(null)
  const searchedQueryRef = useRef(
    restoredQuery === null ? null : nativeChatFindQuery(restoredQuery)
  )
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

  const searchDrawn = useCallback(() => {
    const root = rootRef.current
    const column = root?.querySelector<HTMLElement>(TRANSCRIPT_COLUMN_SELECTOR)
    const scroller = root?.querySelector(TRANSCRIPT_SCROLL_SELECTOR) ?? null
    const unused = [...allMatchesRef.current]
    const scope = visibleTextScope(unused, foldSearchVariants)
    const found = column ? findDomTextSearchRanges(column, query, scope) : []
    const geometry = scroller ? nativeChatFindGeometry(scroller) : null
    const matches = geometry ? found.filter((match) => !geometry.clippedAway(match)) : found
    const newQuery = searchedQueryRef.current !== query
    searchedQueryRef.current = query
    allMatchesRef.current = found
    matchesRef.current = matches
    matchNodesRef.current = new Set(
      matches.flatMap((match) => [match.startContainer, match.endContainer])
    )
    chatFindHighlights.setMatches(instance, matches)
    releaseDomTextSearchRanges(unused)
    setMatchCount(matches.length)
    const kept = keptRef.current
    resumingRef.current = resumingRef.current && !newQuery && kept?.query === query
    const keptIndex = resumingRef.current && kept ? keptMatchIndex(matches, kept) : -1
    if (keptIndex !== -1) {
      resumingRef.current = false
      activate(matches, keptIndex)
      return found
    }
    const anchor = anchorRef.current
    if (!newQuery && matches.length > 0 && anchor?.node.isConnected) {
      activate(matches, survivingMatchIndex(matches, anchor))
      return found
    }
    // A new query, or the active match's row scrolled out of the window: start from what is on screen.
    const bar = barRef.current?.getBoundingClientRect() ?? null
    const first = firstVisibleMatch(matches, scroller, bar)
    keepVisibleRef.current = first.inView
    activate(matches, first.index)
    if (newQuery && first.index !== -1 && !first.inView) {
      revealMatch(matches[first.index])
    }
    return found
  }, [activate, barRef, foldSearchVariants, instance, keptRef, query, revealMatch, rootRef])
  // Latest caller's handler, so a new one each render never re-runs the search effect.
  const onSearchedRef = useRef(onSearched)
  useLayoutEffect(() => {
    onSearchedRef.current = onSearched
  })
  const search = useCallback(() => {
    const found = searchDrawn()
    onSearchedRef.current?.(matchesRef.current, found)
  }, [searchDrawn])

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
    const cancelPendingSearch = (): void => {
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
      cancelPendingSearch()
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
            !isTextGrowth(record) ||
            matchNodesRef.current.has(record.target) ||
            Array.from(record.removedNodes).some((node) => holdsMatch(node, matchNodesRef.current))
        )
      if (now) {
        const openedPrompt = changed.some(
          ({ attributeName, target }) =>
            attributeName === NATIVE_CHAT_FIND_FOLD_ATTRIBUTE &&
            target instanceof Element &&
            !target.hasAttribute(attributeName)
        )
        if (openedPrompt) {
          // ResizeObserver measures the expanded row after frame callbacks. Center the match
          // on the next frame so the list doesn't scroll again for the same growth.
          cancelPendingSearch()
          frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(runSearch)
          })
        } else if (frame == null) {
          frame = requestAnimationFrame(runSearch)
        }
      } else if (timer == null && frame == null) {
        timer = setTimeout(runSearch, TEXT_GROWTH_SEARCH_DELAY_MS)
      }
    })
    // A disclosure opens with a height animation (not a mutation): what it cut off at first shows at its end.
    const onAnimationEnd = (event: Event): void => {
      if (event.target instanceof Node && column?.contains(event.target) && frame == null) {
        frame = requestAnimationFrame(runSearch)
      }
    }
    root.addEventListener('animationend', onAnimationEnd)
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      // Disclosures; row positioning writes `style` on every scroll and is not a content change.
      attributeFilter: [
        'hidden',
        'open',
        'data-state',
        NATIVE_CHAT_FIND_FOLD_ATTRIBUTE,
        NATIVE_CHAT_BOT_FIND_UNFOLDED_ATTRIBUTE
      ]
    })
    return () => {
      observer.disconnect()
      root.removeEventListener('animationend', onAnimationEnd)
      cancelPendingSearch()
    }
  }, [isVisible, query, rootRef, search])

  useEffect(() => () => chatFindHighlights.clear(instance, allMatchesRef.current), [instance])

  useEffect(() => {
    if (!isVisible || !query || activeIndex < 0) {
      return
    }
    return observeFindResize(
      rootRef.current,
      barRef.current,
      () => matchesRef.current[activeIndex],
      keepVisibleRef,
      revealMatch
    )
  }, [activeIndex, barRef, isVisible, query, revealMatch, rootRef])

  const select = useCallback(
    (index: number) => {
      resumingRef.current = false
      // Re-selecting the same hit may not scroll or change the active index.
      keepVisibleRef.current = true
      activate(matchesRef.current, index)
      revealMatch(matchesRef.current[index])
    },
    [activate, revealMatch]
  )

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
      select(index)
    },
    [search, select]
  )
  return { matchCount, activeIndex, step, select }
}
