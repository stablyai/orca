import type { NativeChatResolvedPrompt } from '#shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type {
  NativeChatTurnFold,
  NativeChatTurnFoldRow
} from '#shared/native-chat/transcript/folding/native-chat-turn-fold'
import type { NativeChatTurnStatus } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { readWholeAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { ownCliTooOld } from '#shared/agent-session/failures/agent-session-model-failure-words'
import { nativeChatNoticeBlock } from '#shared/native-chat/transcript/notices/native-chat-notice'
import {
  barsAreOrdered,
  buildTurnSpans,
  contiguousSpan,
  lookupSettledTurnLine,
  rememberSettledTurnLine,
  runsInBackground,
  type SettledTurnInput,
  type TurnBar,
  type TurnLineContext,
  type TurnLineSide
} from './mobile-native-chat-turn-line-cache'

export type MobileNativeChatTurnBars = {
  bars: ReadonlyMap<string, TurnBar>
  quiet: { ids: ReadonlySet<string>; turns: ReadonlySet<string> } | null
  active: NativeChatTurnStatus | null
  activeTurnKey: string | null | undefined
}

/** Against its row: `within` is between the row's words and the steps under them. */
export type MobileNativeChatTurnLineSide = 'above' | 'within' | 'below'

const UNFINISHED_VERDICTS: ReadonlySet<string> = new Set(['failure', 'cancellation', 'superseded'])

/** A card that asks to update the agent's CLI: the turn's line stands above it, as above the raw error. */
function asksForCliUpdate(row: NativeChatMessage): boolean {
  const notice = nativeChatNoticeBlock(row.blocks)
  return (
    notice?.presentation === 'antigravity-outdated' ||
    ownCliTooOld(readWholeAgentSessionFailureFact(notice?.failure)) !== null
  )
}

const drawsReply = (row: NativeChatTurnFoldRow): boolean => row.draws && row.role !== 'user'

function includesRow(ctx: TurnLineContext, index: number, turnKey: string): boolean {
  return (
    ctx.turnKeys[index] === turnKey &&
    !ctx.undrawnRows.has(index) &&
    ctx.rows[index]!.id !== ctx.liveReasoningId
  )
}

function firstReplyIndex(
  ctx: TurnLineContext,
  turnKey: string,
  start: number,
  end: number
): number | undefined {
  for (let index = start; index <= end; index += 1) {
    if (includesRow(ctx, index, turnKey) && drawsReply(ctx.foldRows[index]!)) {
      return index
    }
  }
  return undefined
}

/** The line of a turn whose background step stays out of the fold: right above its first step. */
function lineAboveSteps(
  top: TurnLineSide,
  turnKey: string,
  start: number,
  end: number,
  ctx: TurnLineContext
): TurnLineSide | null {
  const first = firstReplyIndex(ctx, turnKey, start, end)
  if (first === undefined) {
    return top
  }
  let before = top
  for (let index = start; index <= end; index += 1) {
    if (!includesRow(ctx, index, turnKey)) {
      continue
    }
    const { replyEnd, asks, draws } = ctx.foldRows[index]!
    if (replyEnd === 'work' && !asks) {
      return { index, side: 'within' }
    }
    // Words fold once more follow them, but the line must not jump above words already read.
    if (
      replyEnd === undefined &&
      (ctx.wouldFoldRows.has(index) || runsInBackground(ctx.rows[index]!))
    ) {
      if (index === first) {
        return top
      }
      return ctx.ownedTurnKeys[index] !== undefined ? { index, side: 'above' } : before
    }
    if (draws && ctx.ownedTurnKeys[index] !== undefined) {
      before = { index, side: 'below' }
    }
  }
  return null
}

/** Whether a failed call kept below the hidden rows has its words above them. */
function keepsFailureBelow(
  turnKey: string,
  hiddenIndex: number,
  end: number,
  hidden: ReadonlySet<number>,
  ctx: TurnLineContext
): boolean {
  for (let index = hiddenIndex + 1; index <= end; index += 1) {
    if (!includesRow(ctx, index, turnKey) || hidden.has(index)) {
      continue
    }
    const row = ctx.foldRows[index]!
    if (row.role === 'assistant' && row.rendersProse) {
      return false
    }
    if (row.lastCallFailed && !row.outlivesTurn && !row.explainsTurn) {
      return true
    }
  }
  return false
}

/** A settled turn's line draws where the rows it hides are: at the top, or after words that stay,
 *  unless it would part those words from their failed call. */
function foldLine(
  top: TurnLineSide,
  turnKey: string,
  start: number,
  end: number,
  expanded: boolean,
  ctx: TurnLineContext
): TurnLineSide {
  const first = firstReplyIndex(ctx, turnKey, start, end)
  if (first === undefined || (!expanded && ctx.foldedRows.has(first))) {
    return top
  }
  const hidden = expanded ? ctx.wouldFoldRows : ctx.foldedRows
  for (let index = start; index <= end; index += 1) {
    if (
      includesRow(ctx, index, turnKey) &&
      hidden.has(index) &&
      ctx.ownedTurnKeys[index] !== undefined
    ) {
      return index === first || keepsFailureBelow(turnKey, index, end, hidden, ctx)
        ? top
        : { index, side: 'above' }
    }
  }
  return top
}

function settledLine(
  top: TurnLineSide,
  input: SettledTurnInput,
  ctx: TurnLineContext
): TurnLineSide | null {
  const { turnKey, start, end, foldable, expanded, unfinished } = input
  if (foldable) {
    return foldLine(top, turnKey, start, end, expanded, ctx)
  }
  if (unfinished) {
    // Cards outlive their turn and some draw no line, so it stays with the turn's own words.
    for (let index = end; index >= start; index -= 1) {
      if (!includesRow(ctx, index, turnKey)) {
        continue
      }
      const row = ctx.foldRows[index]!
      if (
        row.draws &&
        !row.outlivesTurn &&
        ctx.ownedTurnKeys[index] !== undefined &&
        !asksForCliUpdate(ctx.rows[index]!)
      ) {
        return { index, side: 'below' }
      }
    }
    return top
  }
  for (let index = start; index <= end; index += 1) {
    if (
      includesRow(ctx, index, turnKey) &&
      ctx.ownedTurnKeys[index] !== undefined &&
      runsInBackground(ctx.rows[index]!)
    ) {
      // A background step that failed or still runs stays out of the fold, and so keeps its line.
      return lineAboveSteps(top, turnKey, start, end, ctx)
    }
  }
  return null
}

/** The rows that draw their turn's line, and on which side. A settled turn keeps its line only when it
 *  hides steps to open, or failed or was stopped: then a plain answer has it underneath. A running
 *  turn has none: the live line under the rows is its one line. */
export function mobileNativeChatTurnLineSides({
  turnBars: { bars, quiet, active, activeTurnKey },
  completedByTurn,
  fold,
  wouldFoldRows,
  expandedTurnKeys,
  rows,
  foldRows,
  turnKeys,
  ownedTurnKeys = turnKeys,
  undrawnRows,
  liveReasoningId,
  receipts,
  botAnswers = false,
  turnsContiguous = false
}: {
  turnBars: MobileNativeChatTurnBars
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  fold: NativeChatTurnFold
  /** Rows that would fold if their turn were settled and collapsed, from the fold that already ran. */
  wouldFoldRows: ReadonlySet<number>
  expandedTurnKeys: ReadonlySet<string>
  rows: readonly NativeChatMessage[]
  foldRows: readonly NativeChatTurnFoldRow[]
  /** The turn each row sits in, a worker's start row included, as the fold reads them. */
  turnKeys: readonly (string | undefined)[]
  /** Original turn ownership; rows undefined here only sit in the turn and can't draw its line. */
  ownedTurnKeys?: readonly (string | undefined)[]
  /** Rows the list leaves out, such as quiet bot markers or reply boundaries. */
  undrawnRows: ReadonlySet<number>
  /** Open reasoning row owned by the live line rather than drawn in the list. */
  liveReasoningId: string | undefined
  receipts?: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  botAnswers?: boolean
  /** True when no turn key reappears after another turn key starts, so spans come from `bars`. */
  turnsContiguous?: boolean
}): Map<number, MobileNativeChatTurnLineSide> {
  const sides = new Map<number, MobileNativeChatTurnLineSide>()
  if (bars.size === 0) {
    return sides
  }
  let minUndrawn = Infinity
  if (undrawnRows.size > 0) {
    for (const index of undrawnRows) {
      if (index < minUndrawn) {
        minUndrawn = index
      }
    }
  }
  const ctx: TurnLineContext = {
    rows,
    foldRows,
    foldedRows: fold.foldedRows,
    wouldFoldRows,
    turnKeys,
    ownedTurnKeys,
    undrawnRows,
    liveReasoningId,
    receipts,
    botAnswers,
    minUndrawn
  }
  const contiguous = turnsContiguous && barsAreOrdered(bars)
  const fallbackSpans = contiguous ? null : buildTurnSpans(turnKeys)
  const iterator = bars.entries()
  let current = iterator.next()
  let prevEndExclusive = 0
  while (!current.done) {
    const [turnKey, bar] = current.value
    const next = iterator.next()
    let start: number
    let end: number
    if (contiguous) {
      ;({ start, end } = contiguousSpan(
        turnKey,
        bar,
        next.done ? undefined : next.value[1].index,
        prevEndExclusive,
        turnKeys,
        rows.length
      ))
      prevEndExclusive = Math.max(prevEndExclusive, end + 1)
    } else {
      const span = fallbackSpans!.get(turnKey)
      start = span ? span.start : 0
      end = span ? span.end : -1
    }
    current = next

    const status = turnKey === activeTurnKey ? active : completedByTurn[turnKey]
    if (status?.workedSeconds == null || quiet?.turns.has(turnKey)) {
      continue
    }
    const top: TurnLineSide = { index: bar.index, side: bar.above ? 'above' : 'below' }
    const input: SettledTurnInput = {
      turnKey,
      start,
      end,
      bar,
      foldable: fold.foldableTurnKeys.has(turnKey),
      expanded: expandedTurnKeys.has(turnKey),
      unfinished: status.verdict !== undefined && UNFINISHED_VERDICTS.has(status.verdict)
    }
    const firstRow = contiguous && start <= end ? rows[start] : undefined
    let line = firstRow && lookupSettledTurnLine(firstRow, input, ctx)
    if (line === undefined) {
      line = settledLine(top, input, ctx)
      if (firstRow) {
        rememberSettledTurnLine(firstRow, input, ctx, line)
      }
    }
    if (line) {
      sides.set(line.index, line.side)
    }
  }
  return sides
}

export function mobileNativeChatTurnLineSideProps(side: MobileNativeChatTurnLineSide | undefined): {
  turnStatusAbove?: true
  turnStatusWithin?: true
} {
  return side === 'above'
    ? { turnStatusAbove: true }
    : side === 'within'
      ? { turnStatusWithin: true }
      : {}
}
