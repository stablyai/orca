import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatQuietTurns as quietTurns } from '../../../../../../shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { foldBotItemNotes } from '../../../../../../shared/bots/items/bot-item-note-runs'
import {
  nativeChatGeneratedImageAnswers,
  type NativeChatMarkdownImageSources
} from '../../../../../../shared/native-chat/transcript/images/native-chat-generated-image-answers'
import { nativeChatEventPlan } from '../../../../../../shared/native-chat/transcript/events/native-chat-event-plan'
import {
  NO_LEAVING_TURNS,
  type NativeChatLeavingTurns
} from '../turns/use-native-chat-quiet-turn-leave'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import { isHiddenBotRequestMail, nativeChatBotTimedAnchors } from './native-chat-bot-chat-folds'
import { nativeChatBotChatRowKind } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'

type QuietTurns = ReturnType<typeof quietTurns>

type LeavingTurns = QuietTurns & { lines: NativeChatLeavingTurns }

const NONE_LEAVING: LeavingTurns = { rows: new Set(), turns: new Set(), lines: NO_LEAVING_TURNS }

/** The rows and turn bars quiet turns hide (a turn with a diff or an opened PR stays), split into
 *  those gone and those still fading out (`leavingTurns`, and a watched turn that just settled). */
function nativeChatQuietTurns(
  input: Pick<
    NativeChatTranscriptSlotsInput,
    | 'turnKeys'
    | 'turnDiffs'
    | 'openedPullRequests'
    | 'turnStatuses'
    | 'leavingTurns'
    | 'turnWatch'
    | 'botChat'
  >,
  rows: readonly NativeChatMessage[]
): { quiet: QuietTurns; leaving: LeavingTurns } {
  const { turnKeys, turnDiffs, openedPullRequests, turnStatuses, botChat } = input
  const all = quietTurns(
    rows,
    turnKeys,
    turnStatuses.completedByTurn,
    (key) => turnDiffs.has(key) || openedPullRequests?.has(key) === true,
    { botChat }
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

/** The settled turns, less those fading out: such a turn stays as it stood, open and unfolded. */
export function nativeChatSettledPastLeaving(
  settledTurnKeys: ReadonlySet<string>,
  { turns }: LeavingTurns
): ReadonlySet<string> {
  return turns.size === 0
    ? settledTurnKeys
    : new Set([...settledTurnKeys].filter((key) => !turns.has(key)))
}

/** Whether a fading turn's live line still discloses this thought, whose own row then draws nothing. */
export function nativeChatLeavingLineShows(
  { lines }: LeavingTurns,
  message: NativeChatMessage,
  turnKey: string | undefined
): boolean {
  return turnKey !== undefined && lines.get(turnKey)?.reasoning?.message.id === message.id
}

/** Keeps each fading turn's rows drawn as live, and hands its live line to its last slot, which it
 *  stood under. */
export function keepNativeChatLeavingSlotsLive(
  slots: readonly NativeChatTranscriptSlot[],
  { turns, lines }: LeavingTurns
): void {
  if (turns.size === 0) {
    return
  }
  for (const slot of slots) {
    if (slot.kind === 'message' && slot.leaving === 'row') {
      slot.activeTurnIsWorking = true
    }
  }
  for (const key of turns) {
    const last = slots.findLast((slot) => slot.kind === 'message' && slot.turnKey === key)
    if (last?.kind === 'message') {
      last.leavingLine = lines.get(key) ?? undefined
    }
  }
}

/** The rows the transcript draws from: item notes folded (only asks stay; comments and status moves
 *  live in the item's Activity), generated images answered, then back-to-back status rows about one
 *  thing merged past what quiet turns hide. */
export function nativeChatShownRows(
  input: NativeChatTranscriptSlotsInput,
  settledTurnKeys: ReadonlySet<string>,
  imageSources: NativeChatMarkdownImageSources
): { quiet: QuietTurns; leaving: LeavingTurns; messages: readonly NativeChatMessage[] } {
  const { turnKeys, turnDiffs, openedPullRequests, workers = [] } = input
  const notes = foldBotItemNotes(input.messages, turnKeys)
  const rows = nativeChatGeneratedImageAnswers(notes, turnKeys, settledTurnKeys, imageSources)
  const { quiet, leaving } = nativeChatQuietTurns(input, rows)
  const timedAnchors = input.botChat ? nativeChatBotTimedAnchors(rows, input.timedRows) : undefined
  const messages = nativeChatEventPlan(rows, {
    turnKeys,
    workers,
    quiet,
    separatesEvents: timedAnchors
      ? (message) =>
          input.unfoldBotUpdates === true ||
          timedAnchors.has(message.id) ||
          isHiddenBotRequestMail(message, input.foldedRequestMail) ||
          (message.from !== undefined && nativeChatBotChatRowKind(message) === 'kept')
      : undefined,
    turnEndsDrawing: (key) => turnDiffs.has(key) || openedPullRequests?.has(key) === true
  })
  return { quiet, leaving, messages }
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
