import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import {
  DRAW_AHEAD_SCREENS,
  measureMobileNativeChatRowHeightsFrom,
  mobileNativeChatRowAbove,
  mobileNativeChatRowBelow,
  mobileNativeChatRowBoxBounds,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import {
  clearSavedMobileNativeChatHeights,
  savedMobileNativeChatDrawn,
  type MeasuredRowHeight,
  type MobileNativeChatDrawn
} from './use-mobile-native-chat-place-keeper'

export const FIRST_ROWS = 24
const DRAW_BATCH = 12
const MAX_EXTEND_ROWS = DRAW_BATCH * 3
const TRIM_SCREENS = 6
// Once scrolled off the tail, keep generous fetch headroom so fast flicks on slow links do not stall at the top.
const FETCH_AHEAD_ROWS = 40
const FETCH_REACH_SCREENS = 10
const FALLBACK_ROW_HEIGHT = 88

export type RowHeightsState = {
  scope: string
  layoutKey: string
  heights: Map<string, MeasuredRowHeight>
}
export type ScrollMotion = {
  scope: string
  top: number
  dir: 'up' | 'down' | 'idle'
  width: number
}

export function syncScrollMotion(motion: ScrollMotion, scope: string): void {
  if (motion.scope !== scope) {
    motion.scope = scope
    motion.top = 0
    motion.dir = 'idle'
  }
}

export function trackScrollMotion(m: ScrollMotion, scrollTop: number, byReader: boolean): void {
  if (byReader && Math.abs(scrollTop - m.top) >= 1) {
    m.dir = scrollTop < m.top ? 'up' : 'down'
  }
  m.top = scrollTop
}

export const initialMobileNativeChatDrawn = (scope: string): MobileNativeChatDrawn =>
  savedMobileNativeChatDrawn(scope) ?? { scope, firstKey: null, count: 0 }

export function syncViewportWidth(
  motion: ScrollMotion,
  width: number,
  cur: { heights: Map<string, MeasuredRowHeight>; last: number; n: number },
  onSpacerInvalidated: () => void
): void {
  if (width <= 0) {
    return
  }
  if (motion.width > 0 && Math.abs(width - motion.width) >= 1) {
    cur.heights.clear()
    clearSavedMobileNativeChatHeights()
    if (cur.last < cur.n) {
      onSpacerInvalidated()
    }
  }
  motion.width = width
}

export function syncRowHeights(
  ref: { current: RowHeightsState | null },
  scope: string,
  layoutKey: string
): Map<string, MeasuredRowHeight> {
  const cur = ref.current
  if (cur?.scope === scope && cur.layoutKey === layoutKey) {
    return cur.heights
  }
  const saved = cur?.scope !== scope ? savedMobileNativeChatDrawn(scope) : null
  const reusable = saved?.layoutKey === layoutKey ? saved.heights : undefined
  const heights = reusable ? new Map(reusable) : new Map<string, MeasuredRowHeight>()
  ref.current = { scope, layoutKey, heights }
  return heights
}

export const drawnStateFor = (
  scope: string,
  keys: readonly string[],
  first: number,
  last: number
): MobileNativeChatDrawn => ({
  scope,
  firstKey: keys[first] ?? null,
  count: keys.length - first,
  ...(last < keys.length ? { lastKey: keys[last - 1] ?? null } : {})
})

function fallbackRowHeight(heights: ReadonlyMap<string, MeasuredRowHeight>): number {
  let sum = 0
  let count = 0
  heights.forEach((e) => {
    if (e.height > 0) {
      sum += e.height
      count += 1
    }
  })
  return count > 0 ? Math.round(sum / count) : FALLBACK_ROW_HEIGHT
}

export function sumBottomSpacerHeight(
  keys: readonly string[],
  last: number,
  heights: ReadonlyMap<string, MeasuredRowHeight>
): number {
  let height = 0
  let fallback: number | undefined
  for (let i = last; i < keys.length; i += 1) {
    const measured = heights.get(keys[i]!)
    height += measured ? measured.height : (fallback ??= fallbackRowHeight(heights))
  }
  return height
}

export function resolveMobileNativeChatWindow(
  n: number,
  opening: number,
  kept: MobileNativeChatDrawn | null,
  indexOf: ReadonlyMap<string, number>,
  rowKeys: Pick<MobileNativeChatRowKeys, 'current'>,
  jumpRowKey?: string
): { first: number; last: number } {
  const find = (k: string | null | undefined) =>
    k ? (indexOf.get(k) ?? indexOf.get(rowKeys.current(k) ?? '')) : undefined
  let first =
    kept?.firstKey == null ? opening : (find(kept.firstKey) ?? Math.max(0, n - kept.count))
  const rawLast =
    kept?.lastKey == null ? n : Math.min(n, (find(kept.lastKey) ?? first + FIRST_ROWS - 1) + 1)
  let last = n === 0 ? 0 : Math.min(n, Math.max(rawLast, first + 1))
  const jump = jumpRowKey ? indexOf.get(jumpRowKey) : undefined
  if (jump !== undefined && (jump < first || jump >= last)) {
    first = Math.min(first, jump)
    last = Math.max(last, jump + 1)
    if (last - first > FIRST_ROWS * 3) {
      first = Math.max(0, jump - DRAW_BATCH)
      last = Math.min(n, jump + FIRST_ROWS)
    }
  }
  return { first, last }
}

// Reject near-zero cached heights (e.g. folded interior rows) so expanding a turn cannot trust stale ~0 px entries.
const isTrusted = (
  heights: ReadonlyMap<string, MeasuredRowHeight>,
  key: string,
  row: NativeChatMessage | undefined
) => {
  const entry = heights.get(key)
  return entry !== undefined && entry.item === row && entry.height > 1
}

export function stepMobileNativeChatWindow(
  s: MobileNativeChatScrollNode,
  cur: {
    first: number
    last: number
    opening: number
    rows: readonly NativeChatMessage[]
    keys: readonly string[]
    indexOf: ReadonlyMap<string, number>
    heights: Map<string, MeasuredRowHeight>
  },
  following: boolean,
  scrollDir: 'up' | 'down' | 'idle',
  resting: boolean,
  canCorrectMidScroll = false
): { nextFirst: number; nextLast: number; shouldFetchOlder: boolean } {
  const { first: at, last: end, opening, rows, keys, indexOf: rowAt, heights } = cur
  const total = keys.length
  if (s.clientHeight <= 0) {
    return { nextFirst: at, nextLast: end, shouldFetchOlder: false }
  }
  if (total === 0) {
    return { nextFirst: at, nextLast: end, shouldFetchOlder: s.scrollHeight <= s.clientHeight + 1 }
  }
  const view = s.getBoundingClientRect()
  const box = mobileNativeChatRowBoxBounds(s)
  const abovePx = box ? view.top - box.top : s.scrollHeight - s.clientHeight + s.scrollTop
  const belowPx = box ? box.bottom - view.bottom : -s.scrollTop
  const aboveScreens = abovePx / s.clientHeight
  const belowScreens = belowPx / s.clientHeight
  const drawAheadPx = DRAW_AHEAD_SCREENS * s.clientHeight
  let nextFirst = at
  let nextLast = following ? total : end

  // Jumping straight back to following from a trimmed window skips mounting all intermediate rows.
  if (following && end < total) {
    nextFirst = Math.max(at, opening)
  } else if (at > 0 && aboveScreens < DRAW_AHEAD_SCREENS) {
    nextFirst = Math.max(0, at - DRAW_BATCH)
  } else if (aboveScreens > TRIM_SCREENS && (following ? at < opening : scrollDir === 'down')) {
    const cutIdx = rowAt.get(mobileNativeChatRowAbove(s, drawAheadPx) ?? '')
    if (cutIdx !== undefined && cutIdx > at) {
      nextFirst = Math.min(cutIdx, following ? opening : Math.max(at, nextLast - 1))
    }
  }

  if (!following && end < total && belowScreens < DRAW_AHEAD_SCREENS) {
    if (belowPx < -s.clientHeight) {
      // Viewport jumped deep into the bottom spacer: land in one step so layout effects cannot cascade.
      if (-s.scrollTop <= 1) {
        nextFirst = Math.max(at, opening)
        nextLast = total
      } else {
        const fallback = fallbackRowHeight(heights)
        const topTarget = Math.max(0, -belowPx - s.clientHeight - drawAheadPx)
        let cursor = end
        let hitTop = false
        for (let acc = 0; cursor < total && acc < drawAheadPx - belowPx; cursor += 1) {
          acc += heights.get(keys[cursor]!)?.height ?? fallback
          if (!hitTop && acc >= topTarget) {
            nextFirst = Math.max(0, cursor - DRAW_BATCH)
            hitTop = true
          }
        }
        if (!hitTop) {
          nextFirst = Math.max(at, opening)
        }
        nextLast = Math.max(nextFirst + 1, cursor)
      }
    } else {
      // On Chromium (scroll writes keep momentum) mount within 1 screen and anchor synchronously; on WebKit defer untrusted rows to rest.
      const allowUntrusted = resting || (canCorrectMidScroll && belowScreens < 1)
      if (allowUntrusted || isTrusted(heights, keys[end]!, rows[end])) {
        let cursor = end
        for (
          let acc = 0, trusted = true;
          cursor < total &&
          cursor - end < MAX_EXTEND_ROWS &&
          (allowUntrusted
            ? cursor - end < DRAW_BATCH || (trusted && acc < drawAheadPx - belowPx)
            : trusted && acc < drawAheadPx - belowPx);
          cursor += 1
        ) {
          if (!isTrusted(heights, keys[cursor]!, rows[cursor])) {
            trusted = false
            if (!allowUntrusted) {
              break
            }
          } else {
            acc += heights.get(keys[cursor]!)!.height
          }
        }
        nextLast = Math.max(nextFirst + 1, cursor)
      }
    }
  } else if (
    !following &&
    scrollDir !== 'down' &&
    end > nextFirst + 1 &&
    belowScreens > TRIM_SCREENS
  ) {
    const cutIdx = rowAt.get(mobileNativeChatRowBelow(s, drawAheadPx) ?? '')
    const candidate = cutIdx !== undefined ? Math.max(nextFirst + 1, cutIdx + 1) : end
    if (candidate < end) {
      measureMobileNativeChatRowHeightsFrom(s, keys[candidate]!).forEach((height, k) => {
        const idx = rowAt.get(k)
        if (idx !== undefined && rows[idx]) {
          heights.set(k, { height, item: rows[idx] })
        }
      })
      nextLast = candidate
    }
  }
  return {
    nextFirst,
    nextLast,
    shouldFetchOlder:
      (at === 0 && s.scrollHeight <= s.clientHeight + 1) ||
      (!following && at <= FETCH_AHEAD_ROWS && aboveScreens < FETCH_REACH_SCREENS)
  }
}
