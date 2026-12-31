import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  drawsOnlyQuietMarker,
  nativeChatQuietTurns as quietTurns
} from '#shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { foldBotItemNotes } from '#shared/bots/items/bot-item-note-runs'
import {
  nativeChatGeneratedImageAnswers,
  type NativeChatMarkdownImageSources
} from '#shared/native-chat/transcript/images/native-chat-generated-image-answers'
import { nativeChatEventPlan } from '#shared/native-chat/transcript/events/native-chat-event-plan'
import {
  NO_LEAVING_TURNS,
  type NativeChatLeavingTurns
} from '../turns/use-native-chat-quiet-turn-leave'
import type { NativeChatLiveLine } from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import {
  isHiddenBotRequestMail,
  nativeChatBotTimedAnchors,
  nativeChatCutZone
} from './native-chat-bot-chat-folds'
import { nativeChatBotChatRowKind } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'

type QuietTurns = ReturnType<typeof quietTurns>

type LeavingTurns = QuietTurns & {
  lines: NativeChatLeavingTurns
  /** Its rows as last drawn, by index. */
  asDrawn?: ReadonlyMap<number, NativeChatMessage>
  /** The row each line already fades under; a line moved to another starts its fade again. */
  lineAt?: ReadonlyMap<NativeChatLiveLine, string>
}

const NONE_LEAVING: LeavingTurns = { rows: new Set(), turns: new Set(), lines: NO_LEAVING_TURNS }

/** The rows and turn bars quiet turns hide (a turn with a diff, an opened PR or unloaded rows
 *  stays), split into those gone and those still fading out (`leavingTurns`, and a watched turn that
 *  just settled). */
function nativeChatQuietTurns(
  input: Pick<
    NativeChatTranscriptSlotsInput,
    | 'turnKeys'
    | 'partialTurnKey'
    | 'paintedPartialTurnKey'
    | 'turnDiffs'
    | 'openedPullRequests'
    | 'turnStatuses'
    | 'leavingTurns'
    | 'turnWatch'
    | 'botChat'
    | 'botAnswers'
  >,
  rows: readonly NativeChatMessage[]
): { quiet: QuietTurns; leaving: LeavingTurns } {
  const {
    turnKeys,
    partialTurnKey,
    paintedPartialTurnKey,
    turnDiffs,
    openedPullRequests,
    turnStatuses,
    botChat
  } = input
  const all = quietTurns(
    rows,
    turnKeys,
    turnStatuses.completedByTurn,
    (key) =>
      key === partialTurnKey ||
      key === paintedPartialTurnKey ||
      turnDiffs.has(key) ||
      openedPullRequests?.has(key) === true,
    { botChat, botAnswers: input.botAnswers }
  )
  const { leavingTurns = NO_LEAVING_TURNS } = input
  const watched = input.turnWatch?.read()
  const lines =
    watched && all.turns.has(watched.key)
      ? new Map(leavingTurns).set(watched.key, watched.line)
      : leavingTurns
  if (lines.size === 0) {
    return { quiet: all, leaving: NONE_LEAVING }
  }
  const split = (leaving: boolean): QuietTurns => ({
    rows: new Set([...all.rows].filter((index) => lines.has(turnKeys[index]!) === leaving)),
    turns: new Set([...all.turns].filter((key) => lines.has(key) === leaving))
  })
  return { quiet: split(false), leaving: { ...split(true), lines } }
}

/** Keeps fading turns as they stood: unsettled, so open and unfolded. */
export function unsettleNativeChatLeavingTurns(
  settled: Set<string>,
  { turns }: LeavingTurns
): void {
  for (const key of turns) {
    settled.delete(key)
  }
}

/** Keeps fading turns as `slots` last drew them, read back to each one's bar, on its first row: what
 *  arrives or changes with the end would jump into the fade. */
function asLastDrawn(
  messages: readonly NativeChatMessage[],
  { rows, lines }: LeavingTurns,
  slots: readonly NativeChatTranscriptSlot[],
  unfolded: boolean | undefined
): Pick<LeavingTurns, 'asDrawn' | 'lineAt'> {
  const drawn = new Map<string, NativeChatMessage>()
  const lineAt = new Map<NativeChatLiveLine, string>()
  for (let at = slots.length - 1, bars = lines.size; at >= 0 && bars > 0; at -= 1) {
    const slot = slots[at]!
    if (slot.kind === 'message' && slot.leavingLine) {
      lineAt.set(slot.leavingLine, slot.message.id)
    }
    if (slot.kind === 'message' && slot.turnKey !== undefined && lines.has(slot.turnKey)) {
      const shown = slot.drawsMessage ? (slot.workRun ?? [slot.message]) : []
      shown.forEach((row) => drawn.set(row.id, row))
      bars -= slot.status ? 1 : 0
    }
  }
  const asDrawn = new Map<number, NativeChatMessage>()
  for (const index of unfolded ? [] : rows) {
    const row = messages[index]!
    asDrawn.set(
      index,
      drawn.get(row.id) ?? (drawsOnlyQuietMarker(row) ? row : { ...row, blocks: [] })
    )
  }
  return { asDrawn, lineAt }
}

export function nativeChatRowAsDrawn(
  { asDrawn }: LeavingTurns,
  row: NativeChatMessage,
  index: number
): NativeChatMessage {
  return asDrawn?.get(index) ?? row
}

/** Hands each fading turn's live line to the slot it stood under: the turn's last, or a later one
 *  that starts no other turn (a card Orca added meanwhile). */
export function placeNativeChatLeavingLines(
  slots: readonly NativeChatTranscriptSlot[],
  { turns, lines, lineAt }: LeavingTurns
): void {
  for (const key of turns) {
    const line = lines.get(key)
    const stood = line && lineAt?.get(line)
    let at = slots.findLastIndex(
      (slot) =>
        slot.kind === 'message' && (stood ? slot.message.id === stood : slot.turnKey === key)
    )
    let last = slots[at]
    for (
      let next = stood || !last ? undefined : slots[++at];
      next?.kind === 'message' && !next.status && next.message.role !== 'user';
      next = slots[++at]
    ) {
      last = next
    }
    if (last?.kind === 'message') {
      last.leavingLine = line ?? undefined
    }
  }
}

function planEventsAcrossCut(
  rows: readonly NativeChatMessage[],
  input: NativeChatTranscriptSlotsInput,
  quiet: QuietTurns,
  separatesEvents: ((message: NativeChatMessage) => boolean) | undefined
): readonly NativeChatMessage[] {
  const { turnKeys, turnDiffs, openedPullRequests, workers = [] } = input
  const turnEndsDrawing = (key: string) =>
    turnDiffs.has(key) || openedPullRequests?.has(key) === true
  const segments: [number, number][] = []
  if (input.frozenFoldBoundarySeq !== undefined || input.openingTailSeq !== undefined) {
    let activeZone: -1 | 0 | 1 | undefined
    let start = 0
    for (let index = 0; index < rows.length; index += 1) {
      const zone = nativeChatCutZone(rows[index]!.journalPosition, input)
      if (zone !== undefined) {
        if (activeZone !== undefined && zone !== activeZone) {
          segments.push([start, index])
          start = index
        }
        activeZone = zone
      }
    }
    if (segments.length > 0) {
      segments.push([start, rows.length])
    }
  }
  if (segments.length === 0) {
    return nativeChatEventPlan(rows, { turnKeys, workers, quiet, separatesEvents, turnEndsDrawing })
  }
  const lastIndexByTurn = new Map<string, number>()
  turnKeys.forEach((turnKey, index) => {
    if (turnKey !== undefined) {
      lastIndexByTurn.set(turnKey, index)
    }
  })
  const seenTurns = new Set<string>()
  return segments.flatMap(([segStart, segEnd]) => {
    const segQuietRows = new Set<number>()
    for (const index of quiet.rows) {
      if (index >= segStart && index < segEnd) {
        segQuietRows.add(index - segStart)
      }
    }
    const planned = nativeChatEventPlan(rows.slice(segStart, segEnd), {
      turnKeys: turnKeys.slice(segStart, segEnd),
      workers,
      quiet: {
        rows: segQuietRows,
        turns: seenTurns.size === 0 ? quiet.turns : new Set([...quiet.turns, ...seenTurns])
      },
      separatesEvents,
      turnEndsDrawing: (key) => (lastIndexByTurn.get(key) ?? -1) < segEnd && turnEndsDrawing(key)
    })
    for (let index = segStart; index < segEnd; index += 1) {
      const turnKey = turnKeys[index]
      if (turnKey !== undefined) {
        seenTurns.add(turnKey)
      }
    }
    return planned
  })
}

/** Fold item notes, answer generated images, then merge consecutive status rows past quiet turns. */
export function nativeChatShownRows(
  input: NativeChatTranscriptSlotsInput,
  settledTurnKeys: ReadonlySet<string>,
  imageSources: NativeChatMarkdownImageSources
): { quiet: QuietTurns; leaving: LeavingTurns; messages: readonly NativeChatMessage[] } {
  const { turnKeys } = input
  const notes = foldBotItemNotes(
    input.messages,
    turnKeys,
    input.isWorking || input.lifecycleWorking ? input.liveTurnKey : undefined
  )
  const rows = nativeChatGeneratedImageAnswers(notes, turnKeys, settledTurnKeys, imageSources)
  const { quiet, leaving } = nativeChatQuietTurns(input, rows)
  const timedAnchors = input.botChat ? nativeChatBotTimedAnchors(rows, input.timedRows) : undefined
  const messages = planEventsAcrossCut(
    rows,
    input,
    quiet,
    timedAnchors
      ? (message) =>
          input.unfoldBotUpdates === true ||
          timedAnchors.has(message.id) ||
          isHiddenBotRequestMail(message, input.foldedRequestMail) ||
          (message.from !== undefined && nativeChatBotChatRowKind(message) === 'kept')
      : undefined
  )
  const stood =
    leaving.turns.size > 0 &&
    input.lastDrawn &&
    asLastDrawn(messages, leaving, input.lastDrawn, input.unfoldBotUpdates)
  return { quiet, leaving: stood ? { ...leaving, ...stood } : leaving, messages }
}

/** A new bot's first turn when it only greeted: the intro already shows its start time, so its
 *  bar and response actions don't draw. One that ran tools (an import) or failed keeps them. */
export function nativeChatBotIntroTurn(
  input: Pick<NativeChatTranscriptSlotsInput, 'turnKeys' | 'turnStatuses'>,
  messages: readonly NativeChatMessage[]
): string | undefined {
  const { turnKeys, turnStatuses } = input
  const kickoff = messages.findIndex((message) => message.orcaNotice === 'bot-created')
  const key = kickoff === -1 ? undefined : turnKeys[kickoff]
  if (key === undefined) {
    return undefined
  }
  const verdict = turnStatuses.completedByTurn[key]?.verdict
  const ranTools = messages.some(
    (message, index) =>
      turnKeys[index] === key && message.blocks.some((block) => block.type === 'tool-call')
  )
  return ranTools || (verdict !== undefined && verdict !== 'success') ? undefined : key
}

/** A settling quiet turn's row that fades out whole: one of its hidden rows, or the row holding only
 *  its bar. */
export function nativeChatSlotLeavesWhole(slot: NativeChatTranscriptSlot): boolean {
  return (
    slot.kind === 'message' &&
    (slot.leaving === 'row' ||
      (slot.leaving === 'bar' && !slot.drawsMessage && !slot.turnDiff && !slot.openedPullRequests))
  )
}
