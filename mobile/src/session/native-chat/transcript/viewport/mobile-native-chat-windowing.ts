import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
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
  savedMobileNativeChatDrawn,
  type MobileNativeChatDrawn
} from './use-mobile-native-chat-place-keeper'
import {
  estimatedRowHeight,
  fallbackRowHeight,
  isTrustedMeasuredRow,
  resolvedRowState,
  resolveRowIdentity,
  setMeasuredRowHeight,
  sumBottomSpacerHeight,
  syncRowHeights,
  syncViewportWidth,
  type ResolveRowDisclosure,
  type RowHeightsState,
  type ScrollMotion
} from './mobile-native-chat-row-heights'
import { observeMobileNativeChatResize } from './mobile-native-chat-resize-observer'
import { scrollWritesStopMomentum } from './mobile-native-chat-scroll-motion'

export {
  observeMobileNativeChatResize,
  sumBottomSpacerHeight,
  syncRowHeights,
  syncViewportWidth,
  type ResolveRowDisclosure,
  type RowHeightsState,
  type ScrollMotion
}

export const FIRST_ROWS = 24
export const DRAW_BATCH = 12
// When >= 1.5 screens of draw-ahead already exist, top up in small steps to stay within one 16ms frame budget.
const PREFETCH_BATCH = 4
const MAX_EXTEND_ROWS = DRAW_BATCH * 3
// Cap consecutive synchronous layout-effect window steps so long folded runs never hit React's 50 nested-update limit.
const MAX_SYNC_WINDOW_STEPS = 8
const TRIM_SCREENS = 6
// Bound speculative reads, even when a fling or a slow reply predicts a very long trip.
const FETCH_AHEAD_ROWS = 40
const FETCH_REACH_SCREENS = 10
// Budget one second of travel. One quick reply is a poor predictor of the next one on cellular.
const FETCH_AHEAD_MS = 1_000
const MOTION_IDLE_MS = 150

type WindowStepGate = {
  allow: (fromLayout: boolean, resume: () => void, preferYield?: boolean) => boolean
  reset: () => void
}

export function createWindowStepGate(): WindowStepGate {
  let steps = 0
  let resumed = false
  let cancelPending: (() => void) | null = null
  const clear = () => {
    cancelPending?.()
    cancelPending = null
  }
  return {
    allow(fromLayout, resume, preferYield = false) {
      if (!fromLayout) {
        steps = 0
        resumed = false
        clear()
        return true
      }
      if (resumed) {
        resumed = false
        steps = 1
        return true
      }
      if (preferYield || steps >= MAX_SYNC_WINDOW_STEPS) {
        if (!cancelPending) {
          const run = () => {
            cancelPending = null
            steps = 0
            resumed = true
            resume()
          }
          if (typeof requestAnimationFrame === 'function') {
            const id = requestAnimationFrame(run)
            cancelPending = () => cancelAnimationFrame(id)
          } else {
            const id = setTimeout(run, 0)
            cancelPending = () => clearTimeout(id)
          }
        }
        return false
      }
      steps += 1
      return true
    },
    reset() {
      steps = 0
      resumed = false
      clear()
    }
  }
}

export function syncScrollMotion(motion: ScrollMotion, scope: string): void {
  if (motion.scope !== scope) {
    motion.scope = scope
    motion.top = 0
    motion.dir = 'idle'
    motion.lastMove = undefined
    motion.upwardPxPerMs = undefined
  }
}

export function trackScrollMotion(m: ScrollMotion, scrollTop: number, byReader: boolean): void {
  const delta = m.top - scrollTop
  if (byReader && Math.abs(delta) >= 1) {
    m.dir = delta > 0 ? 'up' : 'down'
    const now = Date.now()
    const elapsed = m.lastMove === undefined ? Infinity : now - m.lastMove
    const idle = elapsed > MOTION_IDLE_MS
    const speed = Math.max(0, delta) / (idle ? 24 : Math.max(8, elapsed))
    m.upwardPxPerMs = idle || delta < 0 ? speed : Math.max(speed, (m.upwardPxPerMs ?? 0) * 0.8)
    m.lastMove = now
  }
  m.top = scrollTop
}

function nearOldestRow(
  m: ScrollMotion,
  first: number,
  abovePx: number,
  height: number,
  rowHeights: RowHeightsState
): boolean {
  if (first > FETCH_AHEAD_ROWS || abovePx >= FETCH_REACH_SCREENS * height) {
    return false
  }
  // Only carry the last fling across a wait when the phone has no older rows left to draw.
  const atEdge = first === 0 && abovePx <= 1
  const movingFor = atEdge ? FETCH_AHEAD_MS : MOTION_IDLE_MS
  const speed =
    m.lastMove !== undefined && Date.now() - m.lastMove < movingFor ? (m.upwardPxPerMs ?? 0) : 0
  const travel = speed * FETCH_AHEAD_MS
  const reach = Math.min(
    height * FETCH_REACH_SCREENS,
    Math.max(height * 1.5, travel + height * 0.5)
  )
  // The mounted box omits rows already on the phone. Drawing them needs no network.
  return abovePx + first * fallbackRowHeight(rowHeights) < reach
}

export const initialMobileNativeChatDrawn = (scope: string): MobileNativeChatDrawn =>
  savedMobileNativeChatDrawn(scope) ?? { scope, firstKey: null, count: 0 }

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

export const resetDrawnToTail = (
  was: MobileNativeChatDrawn,
  scope: string
): MobileNativeChatDrawn =>
  was.scope === scope && was.firstKey === null && was.lastKey === undefined
    ? was
    : { scope, firstKey: null, count: 0 }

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

type RowBoxNode = ReturnType<MobileNativeChatScrollNode['querySelector']>

type LoadedRowsWindow = {
  first: number
  last: number
  opening: number
  rows: readonly NativeChatMessage[]
  keys: readonly string[]
  indexOf: ReadonlyMap<string, number>
  rowHeights: RowHeightsState
  resolveRow?: ResolveRowDisclosure
}

/** The rows that cover `fromPx` to `toPx` below the drawn ones, for a view that jumped past them. */
function windowAfterJumpBelow(
  cur: LoadedRowsWindow,
  resolverId: number,
  fromPx: number,
  toPx: number
): { nextFirst: number; nextLast: number } {
  const { rows, keys, rowHeights, resolveRow } = cur
  const fallback = fallbackRowHeight(rowHeights)
  let nextFirst: number | undefined
  let cursor = cur.last
  for (let acc = 0; cursor < keys.length && acc < toPx; cursor += 1) {
    const measured = rowHeights.heights.get(keys[cursor]!)
    acc += estimatedRowHeight(
      measured,
      rows[cursor],
      resolvedRowState(measured, resolveRow, resolverId, cursor, rows[cursor]),
      () => fallback
    )
    if (nextFirst === undefined && acc >= fromPx) {
      nextFirst = Math.max(0, cursor - DRAW_BATCH)
    }
  }
  nextFirst ??= Math.max(cur.first, cur.opening)
  return { nextFirst, nextLast: Math.max(nextFirst + 1, cursor) }
}

/** Where the drawn rows end once measured ones fill `reachPx`, or `untrustedBatch` rows of any kind are added. */
function endAfterDrawingBelow(
  cur: LoadedRowsWindow,
  resolverId: number,
  reachPx: number,
  untrustedBatch: number
): number {
  const { last: end, rows, keys, rowHeights, resolveRow } = cur
  const { heights } = rowHeights
  const limit = Math.min(keys.length, end + MAX_EXTEND_ROWS)
  let cursor = end
  let acc = 0
  let allTrusted = true
  while (cursor < limit && (cursor - end < untrustedBatch || (allTrusted && acc < reachPx))) {
    const key = keys[cursor]!
    if (isTrustedMeasuredRow(heights, key, cursor, rows[cursor], resolveRow, resolverId)) {
      acc += heights.get(key)!.height
    } else if (untrustedBatch === 0) {
      break
    } else {
      allTrusted = false
    }
    cursor += 1
  }
  return cursor
}

/** Keeps the real heights of the rows from `from` on, which are about to leave the page. */
function rememberCutRowHeights(
  s: MobileNativeChatScrollNode,
  cur: LoadedRowsWindow,
  resolverId: number,
  from: number,
  rowBox?: RowBoxNode
): void {
  const { rows, keys, indexOf, rowHeights, resolveRow } = cur
  measureMobileNativeChatRowHeightsFrom(s, keys[from]!, rowBox).forEach((height, k) => {
    const idx = indexOf.get(k)
    if (idx !== undefined && rows[idx]) {
      const measured = rowHeights.heights.get(k)
      const state = resolvedRowState(measured, resolveRow, resolverId, idx, rows[idx])
      setMeasuredRowHeight(
        rowHeights,
        k,
        { height, item: rows[idx], state, resolvedWithId: resolverId, resolvedIndex: idx },
        idx
      )
    }
  })
}

export function stepMobileNativeChatWindow(
  s: MobileNativeChatScrollNode,
  cur: LoadedRowsWindow,
  following: boolean,
  motion: ScrollMotion,
  resting: boolean,
  rowBox?: RowBoxNode
): {
  nextFirst: number
  nextLast: number
  shouldFetchOlder: boolean
  /** Every loaded row is drawn and still leaves the screen short, so no scroll can ask for more. */
  underfilled?: boolean
  canYield?: boolean
} {
  const { first: at, last: end, opening, keys, indexOf: rowAt, rowHeights } = cur
  const scrollDir = motion.dir
  const resolverId = resolveRowIdentity(cur.resolveRow)
  const total = keys.length
  if (s.clientHeight <= 0) {
    return { nextFirst: at, nextLast: end, shouldFetchOlder: false }
  }
  if (total === 0) {
    return { nextFirst: at, nextLast: end, shouldFetchOlder: s.scrollHeight <= s.clientHeight + 1 }
  }
  const view = s.getBoundingClientRect()
  const box = mobileNativeChatRowBoxBounds(s, rowBox)
  const abovePx = box ? view.top - box.top : s.scrollHeight - s.clientHeight + s.scrollTop
  const belowPx = box ? box.bottom - view.bottom : -s.scrollTop
  const aboveScreens = abovePx / s.clientHeight
  const belowScreens = belowPx / s.clientHeight
  const drawAheadPx = DRAW_AHEAD_SCREENS * s.clientHeight
  // On WebKit a mid-scroll draw needs no scroll write, so a few rows per frame keep heavy ones from stalling a fling.
  const batch = resting || belowPx <= 0 || !scrollWritesStopMomentum() ? DRAW_BATCH : PREFETCH_BATCH
  let nextFirst = at
  let nextLast = following ? total : end

  // Jumping straight back to following from a trimmed window skips mounting all intermediate rows.
  if (following && end < total) {
    nextFirst = Math.max(at, opening)
  } else if (at > 0 && aboveScreens < DRAW_AHEAD_SCREENS) {
    nextFirst = Math.max(0, at - (aboveScreens >= 1.5 ? PREFETCH_BATCH : DRAW_BATCH))
  } else if (aboveScreens > TRIM_SCREENS && (following ? at < opening : scrollDir === 'down')) {
    const cutIdx = rowAt.get(mobileNativeChatRowAbove(s, drawAheadPx, rowBox, view) ?? '')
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
        const fromPx = Math.max(0, -belowPx - s.clientHeight - drawAheadPx)
        const landed = windowAfterJumpBelow(cur, resolverId, fromPx, drawAheadPx - belowPx)
        nextFirst = landed.nextFirst
        nextLast = landed.nextLast
      }
    } else {
      // Mid-scroll, untrusted rows wait until 1 screen away: the list has to correct for their real height.
      const allowUntrusted = resting || belowScreens < 1
      const untrustedBatch = allowUntrusted ? batch : 0
      const reachPx = drawAheadPx - belowPx
      const grownEnd = endAfterDrawingBelow(cur, resolverId, reachPx, untrustedBatch)
      if (grownEnd > end) {
        nextLast = Math.max(nextFirst + 1, grownEnd)
      }
    }
  } else if (
    !following &&
    scrollDir !== 'down' &&
    end > nextFirst + 1 &&
    belowScreens > TRIM_SCREENS
  ) {
    const cutIdx = rowAt.get(mobileNativeChatRowBelow(s, drawAheadPx, rowBox, view) ?? '')
    const candidate = cutIdx !== undefined ? Math.max(nextFirst + 1, cutIdx + 1) : end
    if (candidate < end) {
      rememberCutRowHeights(s, cur, resolverId, candidate, rowBox)
      if (resting && rowHeights.fallbackCount > 0) {
        rowHeights.estimate = null
      }
      nextLast = candidate
    }
  }
  const underfilled = at === 0 && s.scrollHeight <= s.clientHeight + 1
  return {
    nextFirst,
    nextLast,
    underfilled,
    shouldFetchOlder:
      !underfilled && !following && nearOldestRow(motion, at, abovePx, s.clientHeight, rowHeights),
    canYield:
      (nextFirst < at && nextLast === end && aboveScreens >= 1.5) ||
      (batch === PREFETCH_BATCH && nextFirst >= at && nextLast === end + batch)
  }
}
