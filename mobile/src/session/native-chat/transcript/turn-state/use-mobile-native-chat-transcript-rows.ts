import { useMemo } from 'react'
import { mobileNativeChatArrivesAfterTurn } from './mobile-native-chat-bot-turn-edges'
import {
  mobileNativeChatOutlivesTurn,
  mobileNativeChatRunsInBackground,
  mobileNativeChatTurnSummaries,
  type MobileNativeChatTurnSummary
} from './mobile-native-chat-turn-summary'
import {
  mobileNativeChatTurnLineSides,
  type MobileNativeChatTurnBars,
  type MobileNativeChatTurnLineSide
} from './mobile-native-chat-turn-line-sides'
import { mobileNativeChatRowsToldBySteps } from './mobile-native-chat-told-by-steps'
import { mobileNativeChatStartRowTurnKeys } from './mobile-native-chat-start-row-turn-keys'
import {
  mobileNativeChatRowGaps,
  type MobileNativeChatRowGaps
} from '../projection/mobile-native-chat-row-gaps'
import { rowDrawsNothing } from '../../../../../../src/shared/bots/bot-item-note-runs'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import {
  NATIVE_CHAT_EMPTY_TURN_FOLD,
  nativeChatTurnFold,
  nativeChatTurnFoldRow,
  type NativeChatTurnFold,
  type NativeChatTurnFoldRow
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

function mobileNativeChatFoldRow(
  message: NativeChatMessage,
  turnKey: string | undefined,
  receipts: TranscriptRows['receipts'],
  botAnswers: boolean
): NativeChatTurnFoldRow {
  const row = nativeChatTurnFoldRow(message, turnKey, receipts?.get(message.id), botAnswers)
  return { ...row, outlivesTurn: mobileNativeChatOutlivesTurn(message, row.outlivesTurn) }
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
    rows: rows.map((message, index) =>
      mobileNativeChatFoldRow(message, turnKeys[index], receipts, botAnswers)
    ),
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
        message.id !== liveReasoningId &&
        !undrawnRows.has(index) &&
        (receipts?.has(message.id) === true || !rowDrawsNothing(message)),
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
  /** The gap above each drawn row, from its neighbour past rows this projection hides. */
  rowGaps: MobileNativeChatRowGaps
  /** The rows that draw their turn's line, and on which side of the row. */
  turnLines: ReadonlyMap<number, MobileNativeChatTurnLineSide>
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
        ? mobileNativeChatTurnLineSides({
            turnBars: { bars, quiet, active, activeTurnKey },
            completedByTurn,
            fold,
            expandedTurnKeys,
            turnKeys: workTurnKeys,
            foldRowAt: (index) =>
              mobileNativeChatFoldRow(rows[index]!, workTurnKeys[index], receipts, botAnswers),
            ownedAt: (index) => turnKeys[index] !== undefined,
            worksAt: (index) => mobileNativeChatRunsInBackground(rows[index]!),
            drawsAt: (index) => !undrawnRows.has(index) && rows[index]!.id !== liveReasoningId
          })
        : new Map<number, MobileNativeChatTurnLineSide>(),
    [
      active,
      activeTurnKey,
      bars,
      botAnswers,
      completedByTurn,
      enabled,
      expandedTurnKeys,
      fold,
      liveReasoningId,
      quiet,
      receipts,
      rows,
      turnKeys,
      undrawnRows,
      workTurnKeys
    ]
  )
  const rowGaps = useMemo(() => {
    return mobileNativeChatRowGaps(
      rows.length,
      (index) => {
        const message = rows[index]!
        const receipt = receipts?.has(message.id) === true
        return {
          message,
          // An answered receipt stays drawn when its turn folds.
          hidden:
            ((fold.foldedRows.has(index) || undrawnRows.has(index)) && !receipt) ||
            workRuns.joined.has(index) ||
            quiet?.ids.has(message.id) === true,
          bar: turnLines.get(index),
          diff: turnDiffs.get(message.id) !== undefined,
          receipt,
          workRun: workRuns.heads.get(index),
          actions: replyActionIndices.has(index),
          liveReasoning: message.id === liveReasoningId
        }
      },
      // Your message opens a turn with a break: a worker's report that wakes the agent is a step in the
      // work, spaced like the rows around it. So does an update that came after a finished turn.
      (index) =>
        (turnKeys[index] === rows[index]!.id && rows[index]!.from === undefined) ||
        mobileNativeChatArrivesAfterTurn(rows, turnKeys, index)
    )
  }, [
    fold,
    liveReasoningId,
    quiet,
    receipts,
    replyActionIndices,
    rows,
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
