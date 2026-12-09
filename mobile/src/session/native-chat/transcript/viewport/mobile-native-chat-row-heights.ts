import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatTurnRow } from '../projection/use-mobile-native-chat-row-props'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import {
  clearSavedMobileNativeChatHeights,
  savedMobileNativeChatDrawn,
  type MeasuredRowHeight
} from './use-mobile-native-chat-place-keeper'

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

export type RowDisclosure = Pick<
  MobileNativeChatTurnRow,
  | 'foldedAway'
  | 'joinsWorkRun'
  | 'turnStatus'
  | 'reasoningExpanded'
  | 'userMessageOpen'
  | 'turnDiff'
  | 'workRun'
> & { hasReceipt?: boolean }

export type ResolveRowDisclosure = (
  index: number,
  row: NativeChatMessage
) => RowDisclosure | undefined

const isZeroHeight = (state: number): boolean => (state & 3) !== 0 && (state & 4) === 0

export function rowDisclosureState(
  resolveRow: ResolveRowDisclosure | undefined,
  index: number,
  row: NativeChatMessage | undefined
): number {
  const r = resolveRow && row ? resolveRow(index, row) : undefined
  if (!r) {
    return 0
  }
  return (
    (r.foldedAway && !r.hasReceipt ? 1 : 0) |
    (r.joinsWorkRun ? 2 : 0) |
    (r.turnStatus !== null ? 4 : 0) |
    (r.reasoningExpanded ? 8 : 0) |
    (r.userMessageOpen ? 16 : 0) |
    (r.turnDiff !== undefined ? 32 : 0) |
    (r.hasReceipt ? 64 : 0) |
    ((r.workRun?.length ?? 0) << 7)
  )
}

const domElementOf = (node: unknown): Element | null =>
  typeof Element !== 'undefined' && node instanceof Element ? node : null

export function observeMobileNativeChatResize(
  viewportNode: unknown,
  contentNode: unknown,
  roots: Pick<MobileNativeChatScrollRoots, 'observeWith' | 'restoreAll'> | undefined,
  onWidth: (width: number) => void,
  onResize: () => void
): (() => void) | undefined {
  const viewport = domElementOf(viewportNode)
  const content = domElementOf(contentNode)
  if (!viewport || !content || typeof ResizeObserver === 'undefined') {
    return undefined
  }
  onWidth(viewport.clientWidth)
  const observer = new ResizeObserver(() => {
    onWidth(viewport.clientWidth)
    roots?.restoreAll()
    onResize()
  })
  observer.observe(viewport)
  observer.observe(content)
  roots?.observeWith(observer)
  return () => {
    roots?.observeWith(null)
    observer.disconnect()
  }
}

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

export function fallbackRowHeight(heights: ReadonlyMap<string, MeasuredRowHeight>): number {
  let sum = 0
  let count = 0
  heights.forEach((e) => {
    if (!isZeroHeight(e.state) && e.height > 1) {
      sum += e.height
      count += 1
    }
  })
  return count > 0 ? Math.round(sum / count) : FALLBACK_ROW_HEIGHT
}

export function estimatedRowHeight(
  measured: MeasuredRowHeight | undefined,
  row: NativeChatMessage | undefined,
  state: number,
  fallback: () => number
): number {
  if (
    measured &&
    measured.item === row &&
    measured.state === state &&
    (isZeroHeight(state) || measured.height > 1)
  ) {
    return measured.height
  }
  return isZeroHeight(state) ? 0 : fallback()
}

// Reject entries whose message, disclosure state, or non-collapsed height changed so toggles never trust stale rows.
export function isTrustedRowHeight(
  heights: ReadonlyMap<string, MeasuredRowHeight>,
  key: string,
  row: NativeChatMessage | undefined,
  state: number
): boolean {
  const e = heights.get(key)
  return (
    e !== undefined && e.item === row && e.state === state && (isZeroHeight(state) || e.height > 1)
  )
}

export function sumBottomSpacerHeight(
  keys: readonly string[],
  rows: readonly NativeChatMessage[],
  last: number,
  heights: ReadonlyMap<string, MeasuredRowHeight>,
  resolveRow?: ResolveRowDisclosure
): number {
  let height = 0
  let fallback: number | undefined
  for (let i = last; i < keys.length; i += 1) {
    const row = rows[i]
    height += estimatedRowHeight(
      heights.get(keys[i]!),
      row,
      rowDisclosureState(resolveRow, i, row),
      () => (fallback ??= fallbackRowHeight(heights))
    )
  }
  return height
}
