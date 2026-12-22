import {
  nativeChatTurnFold,
  type NativeChatTurnFold,
  type NativeChatTurnFoldRow
} from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-turn-fold'
import type { NativeChatTurnStatus } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'

export type MobileNativeChatTurnBars = {
  bars: ReadonlyMap<string, { index: number; above: boolean }>
  quiet: { ids: ReadonlySet<string>; turns: ReadonlySet<string> } | null
  active: NativeChatTurnStatus | null
  activeTurnKey: string | null | undefined
}

/** Against its row: `within` is between the row's words and the steps under them. */
export type MobileNativeChatTurnLineSide = 'above' | 'within' | 'below'

type Side = { index: number; side: MobileNativeChatTurnLineSide }

const UNFINISHED_VERDICTS: ReadonlySet<string> = new Set(['failure', 'cancellation', 'superseded'])

type TurnRows = {
  indices: readonly number[]
  foldRowAt: (index: number) => NativeChatTurnFoldRow
  /** False for a row that only sits in the turn, which can't look up the turn's line to draw it. */
  ownedAt: (index: number) => boolean
  /** Background work still running: it folds once it finishes. */
  worksAt: (index: number) => boolean
}

const drawsReply = (row: NativeChatTurnFoldRow): boolean => row.draws && row.role !== 'user'

/** The rows of one turn that fold once it settles, whether or not it is open. */
function rowsThatFold({
  indices,
  foldRowAt
}: Pick<TurnRows, 'indices' | 'foldRowAt'>): ReadonlySet<number> {
  const rows = indices.map(foldRowAt)
  const { foldedRows } = nativeChatTurnFold({
    rows,
    settledTurnKeys: new Set(rows.flatMap((row) => row.turnKey ?? [])),
    expandedTurnKeys: new Set()
  })
  return new Set(Array.from(foldedRows, (at) => indices[at]!))
}

/** A running turn's line draws where it won't move the reply when the turn ends: at the turn's top
 *  while nothing is under it, then right above the first step. An answer with no steps yet has none,
 *  as it has none once settled. */
function runningLine(top: Side, turn: TurnRows): Side | null {
  const { indices, foldRowAt, ownedAt, worksAt } = turn
  const first = indices.find((index) => drawsReply(foldRowAt(index)))
  if (first === undefined) {
    return top
  }
  const folds = rowsThatFold(turn)
  let before = top
  for (const index of indices) {
    const { replyEnd, asks, draws } = foldRowAt(index)
    if (replyEnd === 'work' && !asks) {
      return { index, side: 'within' }
    }
    // Words fold once more follow them, but the line must not jump above words already read.
    if (replyEnd === undefined && (folds.has(index) || worksAt(index))) {
      if (index === first) {
        return top
      }
      return ownedAt(index) ? { index, side: 'above' } : before
    }
    if (draws && ownedAt(index)) {
      before = { index, side: 'below' }
    }
  }
  return null
}

/** A settled turn's line draws where the rows it hides are: at the top, or after words that stay. */
function foldLine(top: Side, turn: TurnRows, folded: ReadonlySet<number> | null): Side {
  const first = turn.indices.find((index) => drawsReply(turn.foldRowAt(index)))
  if (first === undefined || folded?.has(first)) {
    return top
  }
  const hidden = folded ?? rowsThatFold(turn)
  const index = turn.indices.find((at) => hidden.has(at) && turn.ownedAt(at))
  return index === undefined || index === first ? top : { index, side: 'above' }
}

/** The rows that draw their turn's line, and on which side. A settled turn keeps its line only when it
 *  hides steps to open, or failed or was stopped: then a plain answer has it underneath. */
export function mobileNativeChatTurnLineSides({
  turnBars: { bars, quiet, active, activeTurnKey },
  completedByTurn,
  fold,
  expandedTurnKeys,
  turnKeys,
  foldRowAt,
  ownedAt,
  worksAt,
  drawsAt
}: {
  turnBars: MobileNativeChatTurnBars
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  fold: NativeChatTurnFold
  expandedTurnKeys: ReadonlySet<string>
  /** The turn each row sits in, a worker's start row included, as the fold reads them. */
  turnKeys: readonly (string | undefined)[]
  /** False for rows the list leaves out, such as the thought the live line shows. */
  drawsAt: (index: number) => boolean
} & Omit<TurnRows, 'indices'>): Map<number, MobileNativeChatTurnLineSide> {
  const indicesByTurn = new Map<string, number[]>()
  turnKeys.forEach((turnKey, index) => {
    if (turnKey !== undefined && drawsAt(index)) {
      const indices = indicesByTurn.get(turnKey)
      if (indices) {
        indices.push(index)
      } else {
        indicesByTurn.set(turnKey, [index])
      }
    }
  })
  const sides = new Map<number, MobileNativeChatTurnLineSide>()
  for (const [turnKey, bar] of bars) {
    const status = turnKey === activeTurnKey ? active : completedByTurn[turnKey]
    if (!status || quiet?.turns.has(turnKey)) {
      continue
    }
    const top: Side = { index: bar.index, side: bar.above ? 'above' : 'below' }
    const turn = { indices: indicesByTurn.get(turnKey) ?? [], foldRowAt, ownedAt, worksAt }
    let line: Side | null = null
    if (status.workedSeconds == null) {
      line = runningLine(top, turn)
    } else if (fold.foldableTurnKeys.has(turnKey)) {
      line = foldLine(top, turn, expandedTurnKeys.has(turnKey) ? null : fold.foldedRows)
    } else if (status.verdict !== undefined && UNFINISHED_VERDICTS.has(status.verdict)) {
      // Cards outlive their turn and some draw no line, so it stays with the turn's own words.
      const last = turn.indices.findLast((index) => {
        const row = foldRowAt(index)
        return row.draws && !row.outlivesTurn && ownedAt(index)
      })
      line = last === undefined ? top : { index: last, side: 'below' }
    } else if (turn.indices.some((index) => worksAt(index) && ownedAt(index))) {
      // A background step that failed or still runs stays out of the fold, and so keeps its line.
      line = runningLine(top, turn)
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
