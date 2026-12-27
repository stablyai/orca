import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatQuietTurns as quietTurns } from '../../../../../../shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { foldBotItemNotes } from '../../../../../../shared/bots/items/bot-item-note-runs'
import {
  nativeChatGeneratedImageAnswers,
  type NativeChatMarkdownImageSources
} from '../../../../../../shared/native-chat/transcript/images/native-chat-generated-image-answers'
import { nativeChatEventPlan } from '../../../../../../shared/native-chat/transcript/events/native-chat-event-plan'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { isHiddenBotRequestMail, nativeChatBotTimedAnchors } from './native-chat-bot-chat-folds'
import { nativeChatBotChatRowKind } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'

type QuietTurns = ReturnType<typeof quietTurns>

/** The rows and turn bars quiet turns hide; a turn with a diff or an opened PR stays. One held for
 *  the closing transition (`heldTurnKeys`) still draws, named by `held`. */
function nativeChatQuietTurns(
  input: Pick<
    NativeChatTranscriptSlotsInput,
    'turnKeys' | 'turnDiffs' | 'openedPullRequests' | 'turnStatuses' | 'heldTurnKeys' | 'botChat'
  >,
  rows: readonly NativeChatMessage[]
): { quiet: QuietTurns; held?: QuietTurns } {
  const { turnKeys, turnDiffs, openedPullRequests, turnStatuses, heldTurnKeys, botChat } = input
  const all = quietTurns(
    rows,
    turnKeys,
    turnStatuses.completedByTurn,
    (key) => turnDiffs.has(key) || openedPullRequests?.has(key) === true,
    { botChat }
  )
  if (!heldTurnKeys?.some((key) => all.turns.has(key))) {
    return { quiet: all }
  }
  const split = (held: boolean): QuietTurns => ({
    rows: new Set(
      [...all.rows].filter((index) => heldTurnKeys.includes(turnKeys[index]!) === held)
    ),
    turns: new Set([...all.turns].filter((key) => heldTurnKeys.includes(key) === held))
  })
  return { quiet: split(false), held: split(true) }
}

/** The rows the transcript draws from: item notes folded (only asks stay; comments and status moves
 *  live in the item's Activity), generated images answered, then back-to-back status rows about one
 *  thing merged past what quiet turns hide. */
export function nativeChatShownRows(
  input: NativeChatTranscriptSlotsInput,
  settledTurnKeys: ReadonlySet<string>,
  imageSources: NativeChatMarkdownImageSources
): { quiet: QuietTurns; held?: QuietTurns; messages: readonly NativeChatMessage[] } {
  const { turnKeys, turnDiffs, openedPullRequests, workers = [] } = input
  const notes = foldBotItemNotes(input.messages, turnKeys)
  const rows = nativeChatGeneratedImageAnswers(notes, turnKeys, settledTurnKeys, imageSources)
  const { quiet, held } = nativeChatQuietTurns(input, rows)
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
  return { quiet, held, messages }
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
