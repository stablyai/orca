import { useMemo } from 'react'
import {
  mobileNativeChatOutlivesTurn,
  mobileNativeChatTurnSummaries,
  type MobileNativeChatTurnSummary
} from './mobile-native-chat-turn-summary'
import { mobileNativeChatRowsToldBySteps } from './mobile-native-chat-told-by-steps'
import { mobileNativeChatFoldedToolRows } from './mobile-native-chat-folded-tool-rows'
import { mobileNativeChatStartRowTurnKeys } from './mobile-native-chat-start-row-turn-keys'
import {
  mobileNativeChatRowGaps,
  type MobileNativeChatRowGaps
} from '../projection/mobile-native-chat-row-gaps'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  NATIVE_CHAT_EMPTY_TURN_FOLD,
  nativeChatTurnFold,
  nativeChatTurnFoldRow,
  type NativeChatTurnFold
} from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-turn-fold'
import {
  nativeChatRowRendersProse,
  nativeChatRowSpeaksOrActs
} from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-trailing-run'
import type { NativeChatTurnStatus } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatWorkRunMember,
  nativeChatWorkRunSpans
} from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-work-run'

type TranscriptRows = {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
}

export type MobileNativeChatWorkRuns = {
  heads: ReadonlyMap<number, readonly NativeChatMessage[]>
  joined: ReadonlySet<number>
}

function mobileNativeChatTurnFold({
  rows,
  turnKeys,
  receipts,
  settledTurnKeys,
  expandedTurnKeys,
  botAnswers
}: TranscriptRows & {
  settledTurnKeys: ReadonlySet<string>
  expandedTurnKeys: ReadonlySet<string>
  botAnswers: boolean
}): NativeChatTurnFold {
  const fold = nativeChatTurnFold({
    rows: rows.map((message, index) => {
      const row = nativeChatTurnFoldRow(
        message,
        turnKeys[index],
        receipts?.get(message.id),
        botAnswers
      )
      return { ...row, outlivesTurn: mobileNativeChatOutlivesTurn(message, row.outlivesTurn) }
    }),
    settledTurnKeys,
    expandedTurnKeys
  })
  // One command, one row: a task row goes while the step that started it shows as its own line.
  const told = mobileNativeChatRowsToldBySteps(
    rows,
    turnKeys,
    fold.foldedRows,
    (turnKey) => expandedTurnKeys.has(turnKey) && settledTurnKeys.has(turnKey)
  )
  return told.length === 0 ? fold : { ...fold, foldedRows: new Set([...fold.foldedRows, ...told]) }
}

// Invisible thoughts neither join nor split work runs; visible thoughts stay inside the run.
function mobileNativeChatWorkRuns({
  rows,
  turnKeys,
  receipts,
  undrawnRows,
  liveReasoningId
}: TranscriptRows & {
  undrawnRows: ReadonlySet<number>
  liveReasoningId: string | undefined
}): MobileNativeChatWorkRuns {
  const spans = nativeChatWorkRunSpans(
    rows.map((message, index) => ({
      // At the top level the live line owns the open thought.
      member: nativeChatWorkRunMember(message, receipts?.has(message.id) === true, false),
      draws:
        message.role === 'reasoning'
          ? message.id !== liveReasoningId &&
            deriveNativeChatRowContent(message.blocks).markdown.trim().length > 0
          : !undrawnRows.has(index),
      scope: turnKeys[index]
    }))
  )
  const heads = new Map<number, readonly NativeChatMessage[]>()
  const joined = new Set<number>()
  for (const [head, ...rest] of spans) {
    if (head === undefined) {
      continue
    }
    heads.set(
      head,
      [head, ...rest].flatMap((index) => rows[index] ?? [])
    )
    for (const index of rest) {
      joined.add(index)
    }
  }
  return { heads, joined }
}

export type MobileNativeChatTurnBars = {
  bars: ReadonlyMap<string, { index: number; above: boolean }>
  quiet: { ids: ReadonlySet<string>; turns: ReadonlySet<string> } | null
  active: NativeChatTurnStatus | null
  activeTurnKey: string | null | undefined
}

const UNFINISHED_VERDICTS: ReadonlySet<string> = new Set(['failure', 'cancellation', 'superseded'])

/** A turn's line draws while the turn runs; once settled, only when it hides steps to open or the turn
 *  failed or was stopped. A plain answer keeps no "Worked for" line. */
function mobileNativeChatTurnLineDraws(
  status: NativeChatTurnStatus | null | undefined,
  foldable: boolean
): status is NativeChatTurnStatus {
  return (
    status != null &&
    (status.workedSeconds == null ||
      foldable ||
      (status.verdict !== undefined && UNFINISHED_VERDICTS.has(status.verdict)))
  )
}

/** The rows that draw their turn's bar, and on which side: a turn whose line draws and isn't quiet. */
function mobileNativeChatBarSides(
  turnBars: MobileNativeChatTurnBars,
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>,
  foldable: ReadonlySet<string>
): Map<number, 'above' | 'below'> {
  const sides = new Map<number, 'above' | 'below'>()
  for (const [turnKey, bar] of turnBars.bars) {
    const status = turnKey === turnBars.activeTurnKey ? turnBars.active : completedByTurn[turnKey]
    if (
      mobileNativeChatTurnLineDraws(status, foldable.has(turnKey)) &&
      !turnBars.quiet?.turns.has(turnKey)
    ) {
      sides.set(bar.index, bar.above ? 'above' : 'below')
    }
  }
  return sides
}

const NO_TURN_BARS: MobileNativeChatTurnBars = {
  bars: new Map(),
  quiet: null,
  active: null,
  activeTurnKey: undefined
}
const NO_RECEIPTS: ReadonlyMap<string, NativeChatResolvedPrompt> = new Map()
const NO_WORK_RUNS: MobileNativeChatWorkRuns = { heads: new Map(), joined: new Set() }
const NO_SETTLED_TURNS: ReadonlySet<string> = new Set()

// Fold/frontier/work-run projection applies only to structured turn rows.
export function useMobileNativeChatTranscriptRows({
  enabled,
  rows,
  turnKeys,
  receipts,
  undrawnRows,
  completedByTurn,
  expandedTurnKeys,
  liveReasoningId,
  turnDiffs,
  turnBars: { bars, quiet, active, activeTurnKey } = NO_TURN_BARS,
  replyActionIndices
}: TranscriptRows & {
  enabled: boolean
  /** Bot answers that are only the quiet marker, which the list leaves out. */
  undrawnRows: ReadonlySet<number>
  /** Turn diffs by the row they draw under (undefined: its turn changed nothing); one ends an
   *  item-note cluster there. */
  turnDiffs: ReadonlyMap<string, unknown>
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  expandedTurnKeys: ReadonlySet<string>
  liveReasoningId: string | undefined
  /** Where turn bars draw, and the rows and bars quiet turns hide. */
  turnBars?: MobileNativeChatTurnBars
  /** Settled replies that draw copy and ⋯. */
  replyActionIndices: ReadonlySet<number>
}): {
  fold: NativeChatTurnFold
  trailingRunIndex: number
  workRuns: MobileNativeChatWorkRuns
  /** The gap above each drawn row, from its neighbour past rows this projection hides, and the kept
   *  rows whose steps fold into their collapsed turn's line. */
  rowGaps: MobileNativeChatRowGaps & { toolsFolded: ReadonlySet<number> }
  /** The rows that draw their turn's line, and on which side of the row. */
  turnLines: ReadonlyMap<number, 'above' | 'below'>
  /** What each turn did, for its folded line. */
  turnSummaries: ReadonlyMap<string, MobileNativeChatTurnSummary>
} {
  const botAnswers = quiet !== null
  const settledTurnKeys = useMemo(
    () =>
      enabled
        ? new Set(
            Object.entries(completedByTurn).flatMap(([turnKey, status]) =>
              status.workedSeconds != null ? [turnKey] : []
            )
          )
        : NO_SETTLED_TURNS,
    [completedByTurn, enabled]
  )
  // A worker's start row folds and counts with the turn that started it.
  const workTurnKeys = useMemo(
    () => mobileNativeChatStartRowTurnKeys(rows, turnKeys),
    [rows, turnKeys]
  )
  const fold = useMemo(
    () =>
      enabled
        ? mobileNativeChatTurnFold({
            rows,
            turnKeys: workTurnKeys,
            receipts,
            settledTurnKeys,
            expandedTurnKeys,
            botAnswers
          })
        : NATIVE_CHAT_EMPTY_TURN_FOLD,
    [botAnswers, enabled, expandedTurnKeys, receipts, rows, settledTurnKeys, workTurnKeys]
  )
  // The turn owns liveness: its frontier stays live between calls, while earlier runs are settled.
  const trailingRunIndex = useMemo(
    () =>
      enabled
        ? rows.findLastIndex(
            (row, index) =>
              !undrawnRows.has(index) &&
              nativeChatRowSpeaksOrActs(
                row,
                nativeChatRowRendersProse(row),
                receipts ?? NO_RECEIPTS
              )
          )
        : -1,
    [enabled, receipts, rows, undrawnRows]
  )
  const workRuns = useMemo(
    () =>
      enabled
        ? mobileNativeChatWorkRuns({ rows, turnKeys, receipts, undrawnRows, liveReasoningId })
        : NO_WORK_RUNS,
    [enabled, liveReasoningId, receipts, rows, turnKeys, undrawnRows]
  )
  const turnLines = useMemo(
    () =>
      enabled
        ? mobileNativeChatBarSides(
            { bars, quiet, active, activeTurnKey },
            completedByTurn,
            fold.foldableTurnKeys
          )
        : new Map<number, 'above' | 'below'>(),
    [active, activeTurnKey, bars, completedByTurn, enabled, fold, quiet]
  )
  const rowGaps = useMemo(() => {
    const hidden = (index: number): boolean =>
      // An answered receipt stays drawn when its turn folds.
      ((fold.foldedRows.has(index) || undrawnRows.has(index)) &&
        receipts?.has(rows[index]!.id) !== true) ||
      workRuns.joined.has(index) ||
      quiet?.ids.has(rows[index]!.id) === true
    // Disabled, the fold has no foldable turns, so no row folds its steps.
    const toolsFolded = mobileNativeChatFoldedToolRows(
      { rows, turnKeys, receipts, hidden, workRuns, turnLines, fold },
      settledTurnKeys,
      expandedTurnKeys
    )
    const gaps = mobileNativeChatRowGaps(
      rows.length,
      (index) => {
        const message = rows[index]!
        return {
          message,
          hidden: hidden(index),
          bar: turnLines.get(index),
          diff: turnDiffs.get(message.id) !== undefined,
          receipt: receipts?.has(message.id) === true,
          workRun: workRuns.heads.get(index),
          toolsFolded: toolsFolded.has(index),
          actions: replyActionIndices.has(index),
          liveReasoning: message.id === liveReasoningId
        }
      },
      // Only your message opens a turn with a break: a worker's report that wakes the agent is a step
      // in the work, spaced like the rows around it.
      (index) => turnKeys[index] === rows[index]!.id && rows[index]!.from === undefined
    )
    return { ...gaps, toolsFolded }
  }, [
    expandedTurnKeys,
    fold,
    liveReasoningId,
    quiet,
    receipts,
    replyActionIndices,
    rows,
    settledTurnKeys,
    turnDiffs,
    turnKeys,
    turnLines,
    undrawnRows,
    workRuns
  ])
  const turnSummaries = useMemo(
    () => mobileNativeChatTurnSummaries(rows, workTurnKeys, settledTurnKeys),
    [rows, settledTurnKeys, workTurnKeys]
  )
  return { fold, trailingRunIndex, workRuns, rowGaps, turnLines, turnSummaries }
}
