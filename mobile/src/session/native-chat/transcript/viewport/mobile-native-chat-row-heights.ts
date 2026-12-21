import { freezeDuringInteractiveKeyboardDrag } from '../../../../mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatTurnRow } from '../projection/use-mobile-native-chat-row-props'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import {
  clearSavedMobileNativeChatHeights,
  savedMobileNativeChatDrawn,
  type MeasuredRowHeight
} from './use-mobile-native-chat-place-keeper'

const FALLBACK_ROW_HEIGHT = 88

type BottomSpacerCache = {
  keys: readonly string[]
  rows: readonly NativeChatMessage[]
  resolveRowId: number
  builtFrom: number
  suffixMeasured: Float64Array
  suffixFallback: Int32Array
}

export type RowHeightsState = {
  scope: string
  layoutKey: string
  heights: Map<string, MeasuredRowHeight>
  fallbackSum: number
  fallbackCount: number
  spacer: BottomSpacerCache | null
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
  | 'hasReceipt'
  | 'joinsWorkRun'
  | 'turnStatus'
  | 'reasoningExpanded'
  | 'userMessageOpen'
  | 'turnDiff'
  | 'workRun'
  | 'rowGap'
> &
  Partial<Pick<MobileNativeChatTurnRow, 'withoutMeta'>>

export type ResolveRowDisclosure = (
  index: number,
  row: NativeChatMessage
) => RowDisclosure | undefined

const isZeroHeight = (state: number): boolean => (state & 3) !== 0 && (state & 4) === 0
const isFallbackSample = (entry: MeasuredRowHeight): boolean =>
  !isZeroHeight(entry.state) && entry.height > 1
const isValidMeasuredHeight = (
  measured: MeasuredRowHeight | undefined,
  row: NativeChatMessage | undefined,
  state: number
): measured is MeasuredRowHeight =>
  measured !== undefined &&
  measured.item === row &&
  measured.state === state &&
  (isZeroHeight(state) || measured.height > 1)

// Assign integer ids to resolver functions so cached row measurements never retain closure graphs.
const resolveRowIds = new WeakMap<ResolveRowDisclosure, number>()
let nextResolveRowId = 1

export function resolveRowIdentity(resolveRow: ResolveRowDisclosure | undefined): number {
  if (!resolveRow) {
    return 0
  }
  const existing = resolveRowIds.get(resolveRow)
  if (existing !== undefined) {
    return existing
  }
  const id = nextResolveRowId
  nextResolveRowId += 1
  resolveRowIds.set(resolveRow, id)
  return id
}

function rowDisclosureState(
  resolveRow: ResolveRowDisclosure | undefined,
  index: number,
  row: NativeChatMessage | undefined
): number {
  const r = resolveRow && row ? resolveRow(index, row) : undefined
  return !r
    ? 0
    : ((r.foldedAway && !r.hasReceipt ? 1 : 0) |
        (r.joinsWorkRun ? 2 : 0) |
        (r.turnStatus !== null ? 4 : 0) |
        (r.reasoningExpanded ? 8 : 0) |
        (r.userMessageOpen ? 16 : 0) |
        (r.turnDiff !== undefined ? 32 : 0) |
        (r.hasReceipt ? 64 : 0) |
        ((r.workRun?.length ?? 0) << 7)) +
        // The gap and a reply's copy and ⋯ are in its measured height: a new neighbour re-measures it.
        ((r.rowGap ?? 0) * 2 ** 32 + (r.withoutMeta === false ? 2 ** 40 : 0))
}

// Assumes resolveRow is pure with respect to its function identity (new closure on any disclosure/receipt change).
export function resolvedRowState(
  measured: MeasuredRowHeight | undefined,
  resolveRow: ResolveRowDisclosure | undefined,
  resolverId: number,
  index: number,
  row: NativeChatMessage | undefined
): number {
  if (
    measured &&
    measured.item === row &&
    measured.resolvedIndex === index &&
    measured.resolvedWithId === resolverId
  ) {
    return measured.state
  }
  const state = rowDisclosureState(resolveRow, index, row)
  if (measured && measured.item === row && measured.state === state) {
    measured.resolvedWithId = resolverId
    measured.resolvedIndex = index
  }
  return state
}

export function observeMobileNativeChatResize(
  viewportNode: unknown,
  contentNode: unknown,
  roots: Pick<MobileNativeChatScrollRoots, 'observeWith' | 'restoreAll'> | undefined,
  onWidth: (width: number) => void,
  onResize: () => void
): (() => void) | undefined {
  const vp = typeof Element !== 'undefined' && viewportNode instanceof Element ? viewportNode : null
  const ct = typeof Element !== 'undefined' && contentNode instanceof Element ? contentNode : null
  if (!vp || !ct || typeof ResizeObserver === 'undefined') {
    return undefined
  }
  onWidth(vp.clientWidth)
  const gated = freezeDuringInteractiveKeyboardDrag(() => {
    onWidth(vp.clientWidth)
    roots?.restoreAll()
    onResize()
  }, true)
  const observer = new ResizeObserver(gated.run)
  ;[vp, ct].forEach((node) => observer.observe(node))
  roots?.observeWith(observer)
  return () => {
    gated.dispose()
    roots?.observeWith(null)
    observer.disconnect()
  }
}

export function createRowHeightsState(
  scope: string,
  layoutKey: string,
  initial?: ReadonlyMap<string, MeasuredRowHeight>
): RowHeightsState {
  const heights = initial ? new Map(initial) : new Map<string, MeasuredRowHeight>()
  let fallbackSum = 0
  let fallbackCount = 0
  heights.forEach((e) => {
    if (isFallbackSample(e)) {
      fallbackSum += e.height
      fallbackCount += 1
    }
  })
  return { scope, layoutKey, heights, fallbackSum, fallbackCount, spacer: null }
}

export function setMeasuredRowHeight(
  state: RowHeightsState,
  key: string,
  entry: MeasuredRowHeight,
  index: number
): void {
  const prev = state.heights.get(key)
  if (prev && isFallbackSample(prev)) {
    state.fallbackSum -= prev.height
    state.fallbackCount -= 1
  }
  state.heights.set(key, entry)
  if (isFallbackSample(entry)) {
    state.fallbackSum += entry.height
    state.fallbackCount += 1
  }
  if (state.fallbackCount === 0) {
    state.fallbackSum = 0
  }
  const cache = state.spacer
  if (cache) {
    if (cache.keys[index] !== key) {
      state.spacer = null
    } else if (index >= cache.builtFrom) {
      cache.builtFrom = Math.min(cache.keys.length, index + 1)
    }
  }
}

export function syncViewportWidth(
  motion: ScrollMotion,
  width: number,
  cur: { rowHeights: RowHeightsState; last: number; n: number },
  onSpacerInvalidated: () => void
): void {
  if (width <= 0) {
    return
  }
  if (motion.width > 0 && Math.abs(width - motion.width) >= 1) {
    cur.rowHeights.heights.clear()
    cur.rowHeights.fallbackSum = 0
    cur.rowHeights.fallbackCount = 0
    cur.rowHeights.spacer = null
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
): RowHeightsState {
  const cur = ref.current
  if (cur?.scope === scope && cur.layoutKey === layoutKey) {
    return cur
  }
  const saved = cur?.scope !== scope ? savedMobileNativeChatDrawn(scope) : null
  const reusable = saved?.layoutKey === layoutKey ? saved.heights : undefined
  const next = createRowHeightsState(scope, layoutKey, reusable)
  ref.current = next
  return next
}

export const fallbackRowHeight = (state: RowHeightsState): number =>
  state.fallbackCount > 0
    ? Math.round(state.fallbackSum / state.fallbackCount)
    : FALLBACK_ROW_HEIGHT

export const estimatedRowHeight = (
  measured: MeasuredRowHeight | undefined,
  row: NativeChatMessage | undefined,
  state: number,
  fallback: () => number
): number =>
  isValidMeasuredHeight(measured, row, state)
    ? measured.height
    : isZeroHeight(state)
      ? 0
      : fallback()

// Reject entries whose message, disclosure state, or non-collapsed height changed so toggles never trust stale rows.
export function isTrustedMeasuredRow(
  heights: ReadonlyMap<string, MeasuredRowHeight>,
  key: string,
  index: number,
  row: NativeChatMessage | undefined,
  resolveRow: ResolveRowDisclosure | undefined,
  resolverId: number
): boolean {
  const e = heights.get(key)
  if (!e || e.item !== row) {
    return false
  }
  const state = resolvedRowState(e, resolveRow, resolverId, index, row)
  return e.state === state && (isZeroHeight(state) || e.height > 1)
}

export function sumBottomSpacerHeight(
  keys: readonly string[],
  rows: readonly NativeChatMessage[],
  last: number,
  source: RowHeightsState,
  resolveRow?: ResolveRowDisclosure
): number {
  const n = keys.length
  const resolverId = resolveRowIdentity(resolveRow)
  const cacheMatches = (c: BottomSpacerCache | null): boolean =>
    c !== null && c.keys === keys && c.rows === rows && c.resolveRowId === resolverId
  if (last >= n) {
    if (source.spacer && !cacheMatches(source.spacer)) {
      source.spacer = null
    }
    return 0
  }
  const start = Math.max(0, last)
  let cache = source.spacer
  if (!cache || !cacheMatches(cache)) {
    const reuse = cache && cache.suffixMeasured.length >= n + 1 ? cache : null
    const suffixMeasured = reuse ? reuse.suffixMeasured : new Float64Array(n + 1)
    const suffixFallback = reuse ? reuse.suffixFallback : new Int32Array(n + 1)
    suffixMeasured[n] = 0
    suffixFallback[n] = 0
    cache = { keys, rows, resolveRowId: resolverId, builtFrom: n, suffixMeasured, suffixFallback }
    source.spacer = cache
  }
  if (start < cache.builtFrom) {
    const { heights } = source
    const { suffixMeasured, suffixFallback } = cache
    for (let i = cache.builtFrom - 1; i >= start; i -= 1) {
      const row = rows[i]
      const measured = heights.get(keys[i]!)
      const state = resolvedRowState(measured, resolveRow, resolverId, i, row)
      const valid = isValidMeasuredHeight(measured, row, state)
      suffixMeasured[i] = suffixMeasured[i + 1]! + (valid ? measured.height : 0)
      suffixFallback[i] = suffixFallback[i + 1]! + (valid || isZeroHeight(state) ? 0 : 1)
    }
    cache.builtFrom = start
  }
  const fallbackCount = cache.suffixFallback[start]!
  return (
    cache.suffixMeasured[start]! +
    (fallbackCount > 0 ? fallbackCount * fallbackRowHeight(source) : 0)
  )
}
