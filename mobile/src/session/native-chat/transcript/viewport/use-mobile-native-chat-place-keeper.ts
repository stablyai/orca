import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { setBoundedScopeCacheEntry } from '#shared/native-chat/input/composer/native-chat-scope-cache'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import {
  DRAW_AHEAD_SCREENS,
  mobileNativeChatReadingDrift,
  mobileNativeChatReadingPlace,
  mobileNativeChatRowAbove,
  type MobileNativeChatReadingUnit,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import { scrollWritesStopMomentum } from './mobile-native-chat-scroll-motion'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import { MAX_CACHED_TRANSCRIPTS } from '../persistence/mobile-native-chat-transcript-cache'

export type MeasuredRowHeight = {
  height: number
  item: unknown
  state: number
  resolvedWithId?: number
  resolvedIndex?: number
}

export type MobileNativeChatDrawn = {
  scope: string
  firstKey: string | null
  count: number
  lastKey?: string | null
  layoutKey?: string
  heights?: ReadonlyMap<string, MeasuredRowHeight>
}

export type MobileNativeChatSavedPlace = Omit<MobileNativeChatDrawn, 'scope'> & {
  place: MobileNativeChatReadingUnit[]
}

// One chat view serves every tab, so each chat's place lives here, for the page's lifetime.
const savedPlaces = new Map<string, MobileNativeChatSavedPlace>()

/** Where the reader left this chat away from its tail; undefined while they follow it. */
export const savedMobileNativeChatPlace = (scope: string): MobileNativeChatSavedPlace | undefined =>
  savedPlaces.get(scope)

/** The rows a chat drew when the reader left it away from its tail, so its place can be put back. */
export function savedMobileNativeChatDrawn(scope: string): MobileNativeChatDrawn | null {
  const saved = savedPlaces.get(scope)
  if (!saved) {
    return null
  }
  const { place: _place, ...drawn } = saved
  return { scope, ...drawn }
}

/** The reader went back to the chat's tail, even while its list is not mounted to see it. */
export function forgetMobileNativeChatPlace(scope: string): void {
  savedPlaces.delete(scope)
}

/** Drop cached row heights across inactive chats when viewport width changes (e.g. rotation or split resize). */
export function clearSavedMobileNativeChatHeights(): void {
  savedPlaces.forEach((saved) => {
    saved.heights = undefined
  })
}

type Committed = {
  first: number
  heldAt: number
  last?: number
  n: number
  keys: readonly string[]
  indexOf: ReadonlyMap<string, number>
  layoutKey: string
  rowKeys: Pick<MobileNativeChatRowKeys, 'scope' | 'current' | 'placement'>
  heights?: ReadonlyMap<string, MeasuredRowHeight>
}

const scrollLimit = (s: MobileNativeChatScrollNode): number => s.clientHeight - s.scrollHeight

// Rounded scroll dimensions can be a pixel off. Check the inner scroll view only at that edge.
function atScrollLimit(s: MobileNativeChatScrollNode, top: number, limit: number): boolean {
  if (top === limit) {
    return true
  }
  if (Math.abs(top - limit) > 1) {
    return false
  }
  const content = s.querySelector(':scope > *')
  return (
    content !== null &&
    Math.abs(s.getBoundingClientRect().top - content.getBoundingClientRect().top) < 1
  )
}

// A new scroll sample must not discard the fraction left by a whole-pixel layout correction.
function carryFractionalDrift(
  previous: MobileNativeChatReadingUnit[] | null,
  sampled: MobileNativeChatReadingUnit[],
  moved: number
): void {
  const first = sampled[0]
  if (!first || !previous || scrollWritesStopMomentum()) {
    return
  }
  const before = previous.find(
    (unit) => unit.key === first.key && unit.member === first.member && unit.placed === first.placed
  )
  const drift = before ? first.top - before.top + moved : 0
  if (drift !== 0 && Math.abs(drift) < 1) {
    for (const unit of sampled) {
      unit.top -= drift
    }
  }
}

const AT_TAIL_SLOP = 80

/** Distinguishes genuine scrolling to the tail from spontaneous column-reverse resets while parked far above. */
export function resolvePlaceKeeperPendingScroll(args: {
  top: number
  notedTop: number
  pendingScroll: number
  resting: boolean
  scrollDir: 'up' | 'down' | 'idle'
}): { reachedTail: boolean; effectivePending: number } {
  const { top, notedTop, pendingScroll, resting, scrollDir } = args
  if (pendingScroll <= 0 || top < -1) {
    return { reachedTail: false, effectivePending: pendingScroll }
  }
  const nearTail = notedTop >= -AT_TAIL_SLOP
  const scrollingDown = !resting && scrollDir === 'down'
  if (nearTail || scrollingDown) {
    return { reachedTail: true, effectivePending: pendingScroll }
  }
  return { reachedTail: false, effectivePending: 0 }
}

/** Keeps the reader's place through list changes, and per chat, so returning to a chat puts it back. */
export function useMobileNativeChatPlaceKeeper<S extends MobileNativeChatScrollNode>(args: {
  latest: RefObject<Committed>
  roots?: MobileNativeChatScrollRoots
  rowBox: () => ReturnType<MobileNativeChatScrollNode['querySelector']>
  isFollowing: () => boolean
  /** Holds the place while the chat shows, but a later visit opens at its end. */
  detachedByOpenRow: () => boolean
  resting: () => boolean
  scrollDir?: () => 'up' | 'down' | 'idle'
  write: (scroller: S, to: number, layoutFrom?: number) => void
  setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
  onEndDistance: (fromEnd: number, byReader: boolean) => void
  onPlaceRestored: (scope: string) => void
}): {
  notePlace: (scroller: S) => void
  noteScroll: (scroller: S) => void
  keepPlace: (scroller: S, force?: boolean) => boolean
  forgetPlace: () => void
} {
  const { latest, roots, isFollowing, detachedByOpenRow, resting, scrollDir, write, setDrawn } =
    args
  const { onEndDistance, onPlaceRestored, rowBox: getRowBox } = args
  const place = useRef<MobileNativeChatReadingUnit[] | null>(null)
  const notedTop = useRef(0)
  const notedLimit = useRef(0)
  // The chat whose place `place` holds; until its saved place is put back, nothing may overwrite it.
  const placedScope = useRef<string | null>(null)
  const placedLayout = useRef(latest.current.layoutKey)

  // Keep one reading anchor so whole-pixel corrections cannot accumulate rounding drift.
  const notePlace = useCallback(
    (s: S, readerFrom?: number) => {
      const { rowKeys, layoutKey, keys, indexOf, first, n, last = n, heights } = latest.current
      if (placedScope.current !== rowKeys.scope) {
        return
      }
      if (isFollowing()) {
        place.current = null
        placedLayout.current = layoutKey
        savedPlaces.delete(rowKeys.scope)
        return
      }
      const view = s.getBoundingClientRect()
      const rowBox = getRowBox()
      const diagram = place.current?.[0]?.diagram
      const sampled = mobileNativeChatReadingPlace(s, rowKeys, rowBox, view, diagram)
      const top = s.scrollTop
      if (readerFrom !== undefined) {
        carryFractionalDrift(place.current, sampled, top - readerFrom)
      }
      place.current = sampled
      notedTop.current = top
      notedLimit.current = scrollLimit(s)
      placedLayout.current = layoutKey
      // A return draws a bounded window around the place, not every row drawn while scrolling.
      const head = mobileNativeChatRowAbove(s, DRAW_AHEAD_SCREENS * s.clientHeight, rowBox, view)
      const from = Math.max(first, indexOf.get(head ?? '') ?? first)
      const tailKey = last < n ? { lastKey: keys[last - 1] ?? null } : {}
      // Share the height map reference (O(1) per scroll event) tagged with layoutKey so stale layouts ignore it.
      const savedHeights = last < n && heights && heights.size > 0 ? { layoutKey, heights } : {}
      const saved: MobileNativeChatSavedPlace = {
        firstKey: keys[from] ?? null,
        count: n - from,
        ...tailKey,
        ...savedHeights,
        place: place.current
      }
      if (detachedByOpenRow()) {
        savedPlaces.delete(rowKeys.scope)
      } else {
        setBoundedScopeCacheEntry(savedPlaces, rowKeys.scope, saved, MAX_CACHED_TRANSCRIPTS)
      }
      const drawnFrom = keys[first]
      if (drawnFrom !== undefined) {
        // Anchor a sliding window to its first drawn row so arriving rows extend below a parked reader.
        setDrawn((was) => {
          const anchored =
            was.scope === rowKeys.scope &&
            was.firstKey !== null &&
            (indexOf.has(was.firstKey) || indexOf.has(rowKeys.current(was.firstKey) ?? ''))
          return anchored
            ? was
            : { scope: rowKeys.scope, firstKey: drawnFrom, count: n - first, ...tailKey }
        })
      }
    },
    [detachedByOpenRow, getRowBox, isFollowing, latest, setDrawn]
  )

  // With nothing saved, or its rows gone, the chat opens following.
  const restorePlace = useCallback(
    (s: S, scope: string): boolean => {
      placedScope.current = scope
      placedLayout.current = latest.current.layoutKey
      const saved = savedPlaces.get(scope)
      const drift =
        saved && mobileNativeChatReadingDrift(saved.place, s, latest.current.rowKeys, roots)
      if (!saved || drift === undefined) {
        place.current = null
        savedPlaces.delete(scope)
        write(s, 0)
        // The same chat's list can mount again, and an open row's place was not saved.
        if (detachedByOpenRow()) {
          onEndDistance(0, true)
        }
        return false
      }
      place.current = saved.place
      write(s, s.scrollTop + drift)
      notedTop.current = s.scrollTop
      notedLimit.current = scrollLimit(s)
      setDrawn((was) => {
        if (was.scope === scope) {
          return was
        }
        const { place: _place, ...drawn } = saved
        return { scope, ...drawn }
      })
      onEndDistance(Math.max(0, -s.scrollTop), false)
      onPlaceRestored(scope)
      return true
    },
    [detachedByOpenRow, latest, onEndDistance, onPlaceRestored, roots, setDrawn, write]
  )

  const keepPlace = useCallback(
    (s: S, force = false): boolean => {
      const { rowKeys, n, layoutKey, heldAt } = latest.current
      if (placedScope.current !== rowKeys.scope) {
        // An empty chat shown meanwhile must not leave the last one placed, or a return would overwrite it.
        placedScope.current = null
        if (n > 0) {
          return !restorePlace(s, rowKeys.scope)
        }
        place.current = null
        return true
      }
      const held = place.current
      const regrouped = placedLayout.current !== layoutKey
      if (!held?.length || isFollowing()) {
        notePlace(s)
        return false
      }
      const limit = scrollLimit(s)
      // The scroll limit rounds to whole pixels. A line can move even when that limit stays the same.
      if (!regrouped && !resting() && !force && scrollWritesStopMomentum()) {
        // A prepend alone must not pick a new anchor. A layout write can absorb the last scroll event.
        if (heldAt === 0 || Math.abs(s.scrollTop - notedTop.current) >= 0.5) {
          notePlace(s)
        }
        return false
      }
      // A shorter range only clamps a reader who lands at its new limit.
      const top = s.scrollTop
      const clamped =
        limit > notedLimit.current && notedTop.current < limit && atScrollLimit(s, top, limit)
      const pendingScroll = clamped ? 0 : top - notedTop.current
      const { reachedTail, effectivePending } = resolvePlaceKeeperPendingScroll({
        top,
        notedTop: notedTop.current,
        pendingScroll,
        resting: resting(),
        scrollDir: scrollDir?.() ?? 'idle'
      })
      const overscrolled =
        (!clamped && top < limit - 0.5) || notedTop.current < notedLimit.current - 0.5
      const drift =
        overscrolled || reachedTail
          ? undefined
          : mobileNativeChatReadingDrift(held, s, rowKeys, roots)
      if (drift === undefined) {
        notePlace(s)
        return false
      }
      const layoutShift = drift + effectivePending
      if (Math.abs(layoutShift) >= 0.5) {
        write(s, top + layoutShift, top)
      }
      // Keep subpixel input pending until a scroll sample adopts it.
      const readerFrom = s.scrollTop - effectivePending
      if (regrouped || Math.abs(effectivePending) >= 0.5) {
        notePlace(s, regrouped ? undefined : readerFrom)
      } else {
        notedTop.current = readerFrom
        notedLimit.current = limit
      }
      return false
    },
    [isFollowing, latest, notePlace, resting, restorePlace, roots, scrollDir, write]
  )

  const noteScroll = useCallback(
    (s: S) => {
      // A scroll event can also precede the resize observer. Don't adopt the shifted row.
      if (place.current?.length && scrollLimit(s) !== notedLimit.current) {
        keepPlace(s)
      } else {
        notePlace(s, notedTop.current)
      }
    },
    [keepPlace, notePlace]
  )

  const forgetPlace = useCallback(() => {
    const { scope } = latest.current.rowKeys
    place.current = null
    placedScope.current = scope
    placedLayout.current = latest.current.layoutKey
    savedPlaces.delete(scope)
  }, [latest])

  return { notePlace, noteScroll, keepPlace, forgetPlace }
}
