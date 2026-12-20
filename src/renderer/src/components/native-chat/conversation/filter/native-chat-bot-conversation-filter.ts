// A bot chat's "My conversation" view: hides the turns other bots, workers and automations started
// (their mail, the bot's work and replies to them, their folds, bars and diffs), and keeps the
// owner's prompts, the turns they started, anything still waiting on the owner (a pending Needs you
// card, an unanswered question, an approval, a failure) and the bot's own words in a hidden turn,
// which may be an owner-facing summary. Display only: the rows themselves are never changed.
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { isQuietBotResult } from '../../../../../../shared/bot-quiet-result'
import { isNativeChatAskCall } from '../../../../../../shared/native-chat/input/questions/native-chat-ask-row'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { nativeChatBotChatRowKind } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from '../slots/native-chat-transcript-slots'

/** A prompt a person sent: typed here, on a paired computer, or through a connector. */
function isPersonPrompt(message: NativeChatMessage): boolean {
  return (
    message.role === 'user' &&
    message.from === undefined &&
    message.automationRun === undefined &&
    message.orcaNotice !== 'bot-created' &&
    message.orcaNotice !== 'card-answer' &&
    message.agentStart !== true
  )
}

/** A turn another agent or an automation opened: bot-to-bot mail, a worker's task or report, a run. */
function opensCoordination(message: NativeChatMessage): boolean {
  if (message.automationRun !== undefined || message.automationRunNotStarted !== undefined) {
    return true
  }
  return (
    message.role === 'user' &&
    message.from !== undefined &&
    // Mail finishing a connector conversation answers the person who asked there.
    !message.from.senders.some((sender) => sender.toConversation)
  )
}

function isFailure(message: NativeChatMessage): boolean {
  return message.blocks.some(
    (block) =>
      (block.type === 'tool-call' && block.state === 'failed') ||
      (block.type === 'tool-result' && block.isError === true) ||
      (block.type === 'text' && (block.tone === 'error' || block.failure !== undefined))
  )
}

/** The bot's own words or pictures, not only its quiet marker or its tools. */
function saysSomething(message: NativeChatMessage): boolean {
  if (message.role !== 'assistant') {
    return false
  }
  const content = deriveNativeChatRowContent(message.blocks)
  const words = content.markdown.trim()
  return content.hasImages || (words.length > 0 && !isQuietBotResult(words))
}

function slotMessages(slot: NativeChatMessageSlot): readonly NativeChatMessage[] {
  return [slot.message, ...(slot.updates ?? []), ...(slot.itemNotes ?? []), ...(slot.workRun ?? [])]
}

function keepsInHiddenTurn(slot: NativeChatMessageSlot): boolean {
  if (slot.needsYou?.length) {
    return true
  }
  const kind = nativeChatBotChatRowKind(slot.message)
  // Background updates, and resolved asks folded with them, are the coordination noise.
  if (kind === 'update' || slot.botUpdateKey !== undefined) {
    return false
  }
  if (kind === 'ask' || kind === 'hidden') {
    // An ask draws as its Needs you card unless resolved; item bookkeeping never draws.
    return kind === 'ask'
  }
  const rows = slotMessages(slot)
  if (rows.some(isPersonPrompt)) {
    return true
  }
  if (slot.message.queued || slot.message.unsent) {
    return true
  }
  if (rows.some((row) => row.blocks.some(isNativeChatAskCall) || isFailure(row))) {
    return true
  }
  // Turn chrome alone (a "Worked for" bar, a diff card) belongs to the hidden turn.
  if (!slot.drawsMessage && slot.receipt === undefined) {
    return false
  }
  return saysSomething(slot.message)
}

export type NativeChatConversationFilterResult = {
  slots: NativeChatTranscriptSlot[]
  /** Coordination turns the view hid, wholly or in part. */
  hiddenTurns: number
}

/** The slots "My conversation" draws. Turns no coordination row opened stay as they are. */
export function nativeChatMyConversationSlots(
  slots: NativeChatTranscriptSlot[]
): NativeChatConversationFilterResult {
  const personTurns = new Set<string>()
  const coordinationTurns = new Set<string>()
  for (const slot of slots) {
    if (slot.kind !== 'message' || slot.turnKey === undefined) {
      continue
    }
    const rows = slotMessages(slot)
    if (rows.some(isPersonPrompt)) {
      personTurns.add(slot.turnKey)
    }
    if (rows.some(opensCoordination)) {
      coordinationTurns.add(slot.turnKey)
    }
  }
  const hidden = new Set([...coordinationTurns].filter((key) => !personTurns.has(key)))
  if (hidden.size === 0) {
    return { slots: [...slots], hiddenTurns: 0 }
  }
  const touched = new Set<string>()
  const kept: NativeChatTranscriptSlot[] = []
  for (const slot of slots) {
    const turn = slot.turnKey
    if (turn === undefined || !hidden.has(turn)) {
      kept.push(slot)
      continue
    }
    if (slot.kind === 'subagent') {
      touched.add(turn)
      continue
    }
    if (keepsInHiddenTurn(slot)) {
      kept.push(
        slot.status !== undefined ||
          slot.turnDiff !== undefined ||
          slot.openedPullRequests !== undefined
          ? { ...slot, status: undefined, turnDiff: undefined, openedPullRequests: undefined }
          : slot
      )
      if (slot.status !== undefined || slot.turnDiff !== undefined) {
        touched.add(turn)
      }
      continue
    }
    touched.add(turn)
  }
  return { slots: kept, hiddenTurns: touched.size }
}

/** Whether the live turn is a coordination turn the view hides, so its live activity line goes too. */
export function nativeChatHidesLiveTurn(
  slots: readonly NativeChatTranscriptSlot[],
  liveTurnKey: string | undefined
): boolean {
  if (liveTurnKey === undefined) {
    return false
  }
  let coordination = false
  for (const slot of slots) {
    if (slot.kind !== 'message' || slot.turnKey !== liveTurnKey) {
      continue
    }
    const rows = slotMessages(slot)
    if (rows.some(isPersonPrompt)) {
      return false
    }
    coordination ||= rows.some(opensCoordination)
  }
  return coordination
}
