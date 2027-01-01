import { useMemo } from 'react'
import { mobileNativeChatArrivesAfterTurn } from './mobile-native-chat-bot-turn-edges'
import {
  mobileNativeChatTurnSummaries,
  type MobileNativeChatTurnSummary
} from './mobile-native-chat-turn-summary'
import {
  mobileNativeChatTurnLineSides,
  type MobileNativeChatTurnBars,
  type MobileNativeChatTurnLineSide
} from './mobile-native-chat-turn-line-sides'
import {
  EMPTY_MOBILE_NATIVE_CHAT_FOLD_BASE,
  EMPTY_MOBILE_NATIVE_CHAT_TURN_FOLD,
  mobileNativeChatFoldBase,
  mobileNativeChatTurnFold,
  type MobileNativeChatTurnFold
} from './mobile-native-chat-turn-fold'
import { mobileNativeChatStartRowTurnKeys } from './mobile-native-chat-start-row-turn-keys'
import { mobileNativeChatRowToolsFold } from './mobile-native-chat-folded-tool-rows'
import {
  mobileNativeChatRowGaps,
  type MobileNativeChatRowGaps
} from '../projection/mobile-native-chat-row-gaps'
import { rowDrawsNothing } from '#shared/bots/items/bot-item-note-runs'
import type { NativeChatResolvedPrompt } from '#shared/native-chat/input/questions/native-chat-resolution-receipt'
import {
  nativeChatRowRendersProse,
  nativeChatRowSpeaksOrActs
} from '#shared/native-chat/transcript/folding/native-chat-trailing-run'
import {
  nativeChatStoppedTurnKeys,
  type NativeChatTurnStatus
} from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  nativeChatRowTakesKeptFailure,
  nativeChatWorkRunMember,
  nativeChatWorkRunSpans
} from '#shared/native-chat/transcript/folding/native-chat-work-run'

type TranscriptRows = {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
}

export type MobileNativeChatWorkRuns = {
  heads: ReadonlyMap<number, readonly NativeChatMessage[]>
  joined: ReadonlySet<number>
}

type RunRows = TranscriptRows & {
  undrawnRows: ReadonlySet<number>
  liveReasoningId: string | undefined
}

function drawsRunRow(
  { rows, receipts, undrawnRows, liveReasoningId }: RunRows,
  index: number
): boolean {
  const message = rows[index]!
  return (
    // At the top level the live line owns the open thought.
    message.id !== liveReasoningId &&
    !undrawnRows.has(index) &&
    (receipts?.has(message.id) === true || !rowDrawsNothing(message))
  )
}

// Invisible thoughts neither join nor split work runs; visible thoughts stay inside the run.
function mobileNativeChatWorkRunSpans(input: RunRows): number[][] {
  const { rows, turnKeys, receipts } = input
  return nativeChatWorkRunSpans(
    rows.map((message, index) => ({
      member: nativeChatWorkRunMember(message, receipts?.has(message.id) === true, false),
      draws: drawsRunRow(input, index),
      scope: turnKeys[index]
    }))
  )
}

/** The runs left once folded rows go, as on desktop: a kept failed call joins the words above it. */
function foldedMobileNativeChatRunSpans(
  input: RunRows,
  spans: number[][],
  { foldedRows, keptFailures }: MobileNativeChatTurnFold
): number[][] {
  const { rows, turnKeys, receipts } = input
  if (keptFailures.size === 0 && !spans.some((span) => span.some((at) => foldedRows.has(at)))) {
    return spans
  }
  const member = (index: number) => nativeChatWorkRunMember(rows[index]!, false, false)
  const drawn = spans.flatMap((span) =>
    nativeChatWorkRunSpans(
      span.map((index) => ({
        member: member(index),
        draws: !foldedRows.has(index),
        scope: undefined
      }))
    ).map((part) => part.flatMap((at) => span[at] ?? []))
  )
  for (const failure of keptFailures) {
    let above = failure - 1
    while (above >= 0 && (foldedRows.has(above) || !drawsRunRow(input, above))) {
      above -= 1
    }
    const words = rows[above]
    if (
      words &&
      turnKeys[above] === turnKeys[failure] &&
      member(failure) === 'tool' &&
      member(above) === null &&
      nativeChatRowTakesKeptFailure(words, receipts?.has(words.id) === true)
    ) {
      drawn.push([above, failure])
    }
  }
  return drawn
}

function mobileNativeChatWorkRuns(
  rows: readonly NativeChatMessage[],
  spans: readonly number[][]
): MobileNativeChatWorkRuns {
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
const NO_RUN_SPANS: number[][] = []
const NO_SETTLED_TURNS: ReadonlySet<string> = new Set()

// Fold/frontier/work-run projection applies only to structured turn rows.
export function useMobileNativeChatTranscriptRows({
  enabled,
  rows,
  turnKeys,
  receipts,
  undrawnRows,
  markerAnswers,
  completedByTurn,
  expandedTurnKeys,
  keptOpenTurnKeys,
  liveReasoningId,
  turnDiffs,
  turnBars: { bars, quiet, active, activeTurnKey } = NO_TURN_BARS,
  replyActionIndices,
  othersInReply
}: TranscriptRows & {
  enabled: boolean
  /** Bot answers that are only the quiet marker, which the list leaves out. */
  undrawnRows: ReadonlySet<number>
  /** The answer each hidden quiet marker follows, which a closed turn keeps in view. */
  markerAnswers?: ReadonlyMap<number, number>
  /** Turn diffs by the row they draw under (undefined: its turn changed nothing); one ends an
   *  item-note cluster there. */
  turnDiffs: ReadonlyMap<string, unknown>
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  expandedTurnKeys: ReadonlySet<string>
  /** Turns that ended under the reader, whose steps have not left the screen. */
  keptOpenTurnKeys: ReadonlySet<string>
  liveReasoningId: string | undefined
  /** Where turn bars draw, and the rows and bars quiet turns hide. */
  turnBars?: MobileNativeChatTurnBars
  /** Settled replies that draw copy and ⋯. */
  replyActionIndices: ReadonlySet<number>
  /** Notes whose changes their reply says. */
  othersInReply?: ReadonlySet<number>
}): {
  fold: MobileNativeChatTurnFold
  trailingRunIndex: number
  workRuns: MobileNativeChatWorkRuns
  /** The runs as if no turn were folded, so opened steps keep their keys through a fold. */
  unfoldedWorkRuns: MobileNativeChatWorkRuns
  /** The gap above each drawn row, from its neighbour past rows this projection hides. */
  rowGaps: MobileNativeChatRowGaps
  /** The rows that draw their turn's line, and on which side of the row. */
  turnLines: ReadonlyMap<number, MobileNativeChatTurnLineSide>
  /** What each turn did, for its folded line. */
  turnSummaries: ReadonlyMap<string, MobileNativeChatTurnSummary>
} {
  const botAnswers = quiet !== null
  // Keyed by value: live updates replace `completedByTurn` without settling or stopping a turn.
  const settledKey = Object.entries(completedByTurn)
    .flatMap(([turnKey, status]) => (status.workedSeconds != null ? [turnKey] : []))
    .join('\n')
  const settledTurnKeys = useMemo(
    () => (enabled && settledKey ? new Set(settledKey.split('\n')) : NO_SETTLED_TURNS),
    [enabled, settledKey]
  )
  const stoppedKey = nativeChatStoppedTurnKeys(completedByTurn).join('\n')
  const stoppedTurnKeys = useMemo(() => new Set(stoppedKey.split('\n')), [stoppedKey])
  // A worker's start row folds and counts with the turn that started it.
  const workTurnKeys = useMemo(
    () => mobileNativeChatStartRowTurnKeys(rows, turnKeys),
    [rows, turnKeys]
  )
  const foldBase = useMemo(
    () =>
      enabled
        ? mobileNativeChatFoldBase({
            rows,
            turnKeys: workTurnKeys,
            receipts,
            markerAnswers,
            stoppedTurnKeys,
            botAnswers
          })
        : EMPTY_MOBILE_NATIVE_CHAT_FOLD_BASE,
    [botAnswers, enabled, markerAnswers, receipts, rows, stoppedTurnKeys, workTurnKeys]
  )
  const fold = useMemo(
    () =>
      enabled
        ? mobileNativeChatTurnFold(
            rows,
            workTurnKeys,
            foldBase,
            settledTurnKeys,
            expandedTurnKeys,
            keptOpenTurnKeys
          )
        : EMPTY_MOBILE_NATIVE_CHAT_TURN_FOLD,
    [enabled, expandedTurnKeys, foldBase, keptOpenTurnKeys, rows, settledTurnKeys, workTurnKeys]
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
  const runRows = useMemo(
    () => ({ rows, turnKeys, receipts, undrawnRows, liveReasoningId }),
    [liveReasoningId, receipts, rows, turnKeys, undrawnRows]
  )
  const runSpans = useMemo(
    () => (enabled ? mobileNativeChatWorkRunSpans(runRows) : NO_RUN_SPANS),
    [enabled, runRows]
  )
  const unfoldedWorkRuns = useMemo(() => mobileNativeChatWorkRuns(rows, runSpans), [rows, runSpans])
  const workRuns = useMemo(() => {
    const drawn = foldedMobileNativeChatRunSpans(runRows, runSpans, fold)
    return drawn === runSpans ? unfoldedWorkRuns : mobileNativeChatWorkRuns(rows, drawn)
  }, [fold, rows, runRows, runSpans, unfoldedWorkRuns])
  const turnLines = useMemo(
    () =>
      enabled
        ? mobileNativeChatTurnLineSides({
            turnBars: { bars, quiet, active, activeTurnKey },
            completedByTurn,
            fold,
            wouldFoldRows: foldBase.wouldFoldRows,
            expandedTurnKeys:
              keptOpenTurnKeys.size > 0
                ? new Set([...expandedTurnKeys, ...keptOpenTurnKeys])
                : expandedTurnKeys,
            rows,
            foldRows: foldBase.foldRows,
            turnKeys: workTurnKeys,
            ownedTurnKeys: turnKeys,
            undrawnRows,
            liveReasoningId,
            receipts,
            botAnswers,
            turnsContiguous: foldBase.turnsContiguous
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
      foldBase,
      keptOpenTurnKeys,
      liveReasoningId,
      quiet,
      receipts,
      rows,
      turnKeys,
      undrawnRows,
      workTurnKeys
    ]
  )
  const liveUnsettledTurnKey =
    active?.workedSeconds == null ? (activeTurnKey ?? undefined) : undefined
  const rowGaps = useMemo(() => {
    const mayFoldTools = fold.foldableTurnKeys.size > 0 && turnLines.size > 0
    return mobileNativeChatRowGaps(
      rows.length,
      (index) => {
        const message = rows[index]!
        const turnKey = turnKeys[index]
        const receipt = receipts?.has(message.id) === true
        const hidden =
          ((fold.foldedRows.has(index) || undrawnRows.has(index)) && !receipt) ||
          workRuns.joined.has(index) ||
          quiet?.ids.has(message.id) === true
        const workRun = workRuns.heads.get(index)
        return {
          message,
          turnKey,
          // An answered receipt stays drawn when its turn folds.
          hidden,
          bar: turnLines.get(index),
          diff: turnDiffs.get(message.id) !== undefined,
          receipt,
          workRun,
          toolsFolded:
            mayFoldTools &&
            !hidden &&
            !receipt &&
            message.role === 'assistant' &&
            turnKey !== undefined &&
            turnKey !== liveUnsettledTurnKey &&
            fold.foldableTurnKeys.has(turnKey) &&
            !expandedTurnKeys.has(turnKey) &&
            !keptOpenTurnKeys.has(turnKey) &&
            bars.has(turnKey) &&
            quiet?.turns.has(turnKey) !== true &&
            mobileNativeChatRowToolsFold(message, workRun),
          actions: replyActionIndices.has(index),
          liveReasoning: message.id === liveReasoningId,
          othersInReply: othersInReply?.has(index)
        }
      },
      // Your message opens a turn with a break: a worker's report that wakes the agent is a step in the
      // work, spaced like the rows around it. So does an update that came after a finished turn.
      (index) =>
        (turnKeys[index] === rows[index]!.id && rows[index]!.from === undefined) ||
        mobileNativeChatArrivesAfterTurn(rows, turnKeys, index)
    )
  }, [
    bars,
    expandedTurnKeys,
    fold,
    keptOpenTurnKeys,
    liveReasoningId,
    liveUnsettledTurnKey,
    quiet,
    receipts,
    othersInReply,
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
  return { fold, trailingRunIndex, workRuns, unfoldedWorkRuns, rowGaps, turnLines, turnSummaries }
}
