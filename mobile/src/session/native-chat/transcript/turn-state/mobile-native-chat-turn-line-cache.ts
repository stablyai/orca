import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnFoldRow } from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-turn-fold-row'
import type { MobileNativeChatTurnLineSide } from './mobile-native-chat-turn-line-sides'
import { mobileNativeChatRunsInBackground } from './mobile-native-chat-turn-summary'

export type TurnLineSide = { index: number; side: MobileNativeChatTurnLineSide }
export type TurnBar = { index: number; above: boolean }

export type TurnLineContext = {
  rows: readonly NativeChatMessage[]
  foldRows: readonly NativeChatTurnFoldRow[]
  foldedRows: ReadonlySet<number>
  wouldFoldRows: ReadonlySet<number>
  turnKeys: readonly (string | undefined)[]
  ownedTurnKeys: readonly (string | undefined)[]
  undrawnRows: ReadonlySet<number>
  liveReasoningId: string | undefined
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
  botAnswers: boolean
  minUndrawn: number
}

export type SettledTurnInput = {
  turnKey: string
  start: number
  end: number
  bar: TurnBar
  foldable: boolean
  expanded: boolean
  unfinished: boolean
}

type CachedSettledTurn = {
  turnKey: string
  start: number
  end: number
  barIndex: number
  barAbove: boolean
  unfinished: boolean
  foldable: boolean
  expanded: boolean
  botAnswers: boolean
  hadReceipts: boolean
  receiptsRef: WeakRef<ReadonlyMap<string, NativeChatResolvedPrompt>> | null
  hadUndrawn: boolean
  undrawnRef: WeakRef<ReadonlySet<number>> | null
  matchedLiveReasoningId: string | undefined
  allOwned: boolean
  allInTurn: boolean
  lastRow: NativeChatMessage | null
  middleRows: readonly NativeChatMessage[] | null
  turnKeysSnapshot: readonly (string | undefined)[] | null
  ownedSnapshot: readonly boolean[] | null
  /** Stored only for collapsed foldable turns so cross-turn told-by-steps changes invalidate cache. */
  foldedSnapshot: readonly boolean[] | null
  line: TurnLineSide | null
}

/** Keyed by a settled turn's first row so streaming updates reuse finished turns' line placements. */
const settledTurnCache = new WeakMap<NativeChatMessage, CachedSettledTurn>()
const runsInBackgroundCache = new WeakMap<NativeChatMessage, boolean>()

export function runsInBackground(message: NativeChatMessage): boolean {
  let runs = runsInBackgroundCache.get(message)
  if (runs === undefined) {
    runs = mobileNativeChatRunsInBackground(message)
    runsInBackgroundCache.set(message, runs)
  }
  return runs
}

function matchesSettledCache(
  cached: CachedSettledTurn,
  { turnKey, start, end, bar, unfinished, foldable, expanded }: SettledTurnInput,
  ctx: TurnLineContext
): boolean {
  const hasReceipts = ctx.receipts != null && ctx.receipts.size > 0
  if (
    cached.turnKey !== turnKey ||
    cached.start !== start ||
    cached.end !== end ||
    cached.barIndex !== bar.index ||
    cached.barAbove !== bar.above ||
    cached.unfinished !== unfinished ||
    cached.foldable !== foldable ||
    cached.expanded !== expanded ||
    cached.botAnswers !== ctx.botAnswers ||
    cached.hadReceipts !== hasReceipts ||
    (hasReceipts && cached.receiptsRef?.deref() !== ctx.receipts)
  ) {
    return false
  }
  if (cached.hadUndrawn && cached.undrawnRef?.deref() !== ctx.undrawnRows) {
    return false
  }
  const { liveReasoningId, rows, turnKeys, ownedTurnKeys, foldedRows, undrawnRows } = ctx
  if (
    cached.matchedLiveReasoningId !== undefined &&
    liveReasoningId !== cached.matchedLiveReasoningId
  ) {
    return false
  }
  const checkLiveId = liveReasoningId !== undefined && cached.matchedLiveReasoningId === undefined
  const checkNewUndrawn = !cached.hadUndrawn && end >= ctx.minUndrawn
  const fastOwned = cached.allOwned && ownedTurnKeys === turnKeys
  const foldedSnapshot = cached.foldedSnapshot
  for (let index = start; index <= end; index += 1) {
    const offset = index - start
    const expectedKey = cached.allInTurn ? turnKey : cached.turnKeysSnapshot![offset]
    if (turnKeys[index] !== expectedKey) {
      return false
    }
    if (expectedKey !== turnKey) {
      continue
    }
    if (checkNewUndrawn && undrawnRows.has(index)) {
      return false
    }
    const row = rows[index]!
    // `index === start` already matched the WeakMap key `firstRow`.
    if (index > start) {
      const expectedRow = index === end ? cached.lastRow : cached.middleRows![offset - 1]
      if (row !== expectedRow) {
        return false
      }
    }
    if (
      !fastOwned &&
      (ownedTurnKeys[index] !== undefined) !==
        (cached.allOwned ? true : cached.ownedSnapshot![offset])
    ) {
      return false
    }
    if (foldedSnapshot !== null && foldedRows.has(index) !== foldedSnapshot[offset]) {
      return false
    }
    if (checkLiveId && row.id === liveReasoningId) {
      return false
    }
  }
  return true
}

export function buildTurnSpans(
  turnKeys: readonly (string | undefined)[]
): Map<string, { start: number; end: number }> {
  const spans = new Map<string, { start: number; end: number }>()
  for (let index = 0; index < turnKeys.length; index += 1) {
    const turnKey = turnKeys[index]
    if (turnKey === undefined) {
      continue
    }
    const span = spans.get(turnKey)
    if (span) {
      span.end = index
    } else {
      spans.set(turnKey, { start: index, end: index })
    }
  }
  return spans
}

export function barsAreOrdered(bars: ReadonlyMap<string, TurnBar>): boolean {
  let previous = -1
  for (const bar of bars.values()) {
    if (bar.index < previous) {
      return false
    }
    previous = bar.index
  }
  return true
}

export function contiguousSpan(
  turnKey: string,
  bar: TurnBar,
  nextBarIndex: number | undefined,
  prevEndExclusive: number,
  turnKeys: readonly (string | undefined)[],
  rowCount: number
): { start: number; end: number } {
  let start = bar.index
  if (bar.above) {
    for (let probe = start - 1; probe >= prevEndExclusive; probe -= 1) {
      const key = turnKeys[probe]
      if (key === turnKey) {
        start = probe
      } else if (key !== undefined) {
        break
      }
    }
  }
  let end = nextBarIndex === undefined ? rowCount - 1 : nextBarIndex - 1
  while (end > start && turnKeys[end] !== turnKey) {
    end -= 1
  }
  if (start < rowCount && turnKeys[start] !== turnKey) {
    end = start - 1
  }
  return { start, end }
}

export function lookupSettledTurnLine(
  firstRow: NativeChatMessage,
  input: SettledTurnInput,
  ctx: TurnLineContext
): TurnLineSide | null | undefined {
  const cached = settledTurnCache.get(firstRow)
  return cached && matchesSettledCache(cached, input, ctx) ? cached.line : undefined
}

export function rememberSettledTurnLine(
  firstRow: NativeChatMessage,
  { turnKey, start, end, bar, unfinished, foldable, expanded }: SettledTurnInput,
  ctx: TurnLineContext,
  line: TurnLineSide | null
): void {
  const { rows, turnKeys, ownedTurnKeys, undrawnRows, liveReasoningId, foldedRows } = ctx
  const sameOwnedKeys = ownedTurnKeys === turnKeys
  let allInTurn = true
  let allOwned = true
  let hadUndrawn = false
  let matchedLiveReasoningId: string | undefined
  for (let index = start; index <= end; index += 1) {
    if (turnKeys[index] !== turnKey) {
      allInTurn = false
      continue
    }
    if (!sameOwnedKeys && ownedTurnKeys[index] === undefined) {
      allOwned = false
    }
    if (undrawnRows.size > 0 && undrawnRows.has(index)) {
      hadUndrawn = true
    }
    if (liveReasoningId !== undefined && rows[index]!.id === liveReasoningId) {
      matchedLiveReasoningId = liveReasoningId
    }
  }
  const hasReceipts = ctx.receipts != null && ctx.receipts.size > 0
  const length = end - start + 1
  settledTurnCache.set(firstRow, {
    turnKey,
    start,
    end,
    barIndex: bar.index,
    barAbove: bar.above,
    unfinished,
    foldable,
    expanded,
    botAnswers: ctx.botAnswers,
    hadReceipts: hasReceipts,
    receiptsRef: hasReceipts ? new WeakRef(ctx.receipts!) : null,
    hadUndrawn,
    undrawnRef: hadUndrawn ? new WeakRef(undrawnRows) : null,
    matchedLiveReasoningId,
    allOwned,
    allInTurn,
    lastRow: end > start ? rows[end]! : null,
    middleRows: length > 2 ? rows.slice(start + 1, end) : null,
    turnKeysSnapshot: allInTurn ? null : turnKeys.slice(start, end + 1),
    ownedSnapshot: allOwned
      ? null
      : Array.from({ length }, (_, offset) => ownedTurnKeys[start + offset] !== undefined),
    foldedSnapshot:
      foldable && !expanded
        ? Array.from({ length }, (_, offset) => foldedRows.has(start + offset))
        : null,
    line
  })
}
