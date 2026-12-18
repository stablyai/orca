import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatQuietTurns as quietTurns } from '../../../../../../shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { foldBotItemNotes } from '../../../../../../shared/bots/bot-item-note-runs'
import {
  nativeChatGeneratedImageAnswers,
  type NativeChatMarkdownImageSources
} from '../../../../../../shared/native-chat/transcript/images/native-chat-generated-image-answers'
import { nativeChatEventPlan } from '../../../../../../shared/native-chat/transcript/events/native-chat-event-plan'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import { isHiddenBotRequestMail, nativeChatBotTimedAnchors } from './native-chat-bot-chat-folds'
import { nativeChatBotChatRowKind } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'

type QuietTurns = ReturnType<typeof quietTurns>

const NO_QUIET: QuietTurns = { rows: new Set(), turns: new Set() }

function turnEndsWithCards(
  input: Pick<
    NativeChatTranscriptSlotsInput,
    'turnDiffs' | 'openedPullRequests' | 'claudeArtifacts'
  >,
  key: string
): boolean {
  return (
    input.turnDiffs.has(key) ||
    input.openedPullRequests?.has(key) === true ||
    input.claudeArtifacts?.has(key) === true
  )
}

/** The rows and turn bars quiet turns hide (a turn with a diff or an opened PR stays), split into
 *  those gone and those still fading out (`leavingTurnKeys`). */
function nativeChatQuietTurns(
  input: Pick<
    NativeChatTranscriptSlotsInput,
    | 'turnKeys'
    | 'turnDiffs'
    | 'openedPullRequests'
    | 'claudeArtifacts'
    | 'turnStatuses'
    | 'leavingTurnKeys'
    | 'botChat'
  >,
  rows: readonly NativeChatMessage[]
): { quiet: QuietTurns; leaving: QuietTurns } {
  const { turnKeys, turnStatuses, leavingTurnKeys, botChat } = input
  const all = quietTurns(
    rows,
    turnKeys,
    turnStatuses.completedByTurn,
    (key) => turnEndsWithCards(input, key),
    { botChat }
  )
  if (!leavingTurnKeys?.size) {
    return { quiet: all, leaving: NO_QUIET }
  }
  const split = (leaving: boolean): QuietTurns => ({
    rows: new Set(
      [...all.rows].filter((index) => leavingTurnKeys.has(turnKeys[index]!) === leaving)
    ),
    turns: new Set([...all.turns].filter((key) => leavingTurnKeys.has(key) === leaving))
  })
  return { quiet: split(false), leaving: split(true) }
}

/** The rows the transcript draws from: item notes folded (only asks stay; comments and status moves
 *  live in the item's Activity), generated images answered, then back-to-back status rows about one
 *  thing merged past what quiet turns hide. */
export function nativeChatShownRows(
  input: NativeChatTranscriptSlotsInput,
  settledTurnKeys: ReadonlySet<string>,
  imageSources: NativeChatMarkdownImageSources
): { quiet: QuietTurns; leaving: QuietTurns; messages: readonly NativeChatMessage[] } {
  const { turnKeys, workers = [] } = input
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
    turnEndsDrawing: (key) => turnEndsWithCards(input, key)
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
  const kickoff = messages.findIndex((message) => message.topoNotice === 'bot-created')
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
      (slot.leaving === 'bar' &&
        !slot.drawsMessage &&
        !slot.turnDiff &&
        !slot.openedPullRequests &&
        !slot.claudeArtifacts))
  )
}
