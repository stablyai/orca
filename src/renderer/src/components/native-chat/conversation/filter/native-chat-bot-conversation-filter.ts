// A bot chat's "My conversation" view: hides the turns other bots, workers and automations started
// (their mail, the bot's work and replies to them, their folds, bars and diffs), and keeps the
// owner's prompts, the turns they started, anything still waiting on the owner (a pending Needs you
// card, an unanswered question, an approval, a failure) and the bot's own words in a hidden turn,
// which may be an owner-facing summary. Display only: the rows themselves are never changed.
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import { isNativeChatAskCall } from '#shared/native-chat/input/questions/native-chat-ask-row'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import { nativeChatBotChatRowKind } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { agentMessageSessionWorker } from '#shared/agent-session/view/messages/agent-message-dispatch'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'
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
  // A wait's run that answers back into the connector thread the owner asked in.
  if (message.automationRun?.toConversation) {
    return false
  }
  if (message.automationRun !== undefined || message.automationRunNotStarted !== undefined) {
    return true
  }
  const senders = message.from?.senders ?? []
  return (
    message.role === 'user' &&
    message.from !== undefined &&
    // Mail finishing a connector conversation answers the person who asked there.
    !senders.some((sender) => sender.toConversation)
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

/** A background update row or fold: bot/worker mail, worker starts, automation rows, terse cards. */
function isCoordinationRow(slot: NativeChatMessageSlot): boolean {
  return (
    slot.botUpdateKey !== undefined ||
    slot.updates !== undefined ||
    nativeChatBotChatRowKind(slot.message) === 'update'
  )
}

/** A connector conversation's report or wait run: it answers the person who asked there. */
function answersConnectorThread(message: NativeChatMessage): boolean {
  return (
    message.automationRun?.toConversation === true ||
    message.from?.senders.some((sender) => sender.toConversation) === true
  )
}

/** Whether any row of the slot, fold members included, answers a connector conversation. */
function slotAnswersConnectorThread(slot: NativeChatMessageSlot): boolean {
  return slotMessages(slot).some(answersConnectorThread)
}

/** A failed worker's mail is an update row the fold keeps apart, so the owner sees the failure. */
function reportsFailedWorker(
  message: NativeChatMessage,
  workers: readonly OrchestrationSessionWorker[]
): boolean {
  return (
    message.from !== undefined && agentMessageSessionWorker(message, workers)?.state === 'failed'
  )
}

function slotReportsFailedWorker(
  slot: NativeChatMessageSlot,
  workers: readonly OrchestrationSessionWorker[]
): boolean {
  return workers.length > 0 && slotMessages(slot).some((row) => reportsFailedWorker(row, workers))
}

function keepsInHiddenTurn(
  slot: NativeChatMessageSlot,
  workers: readonly OrchestrationSessionWorker[]
): boolean {
  if (
    slot.needsYou?.length ||
    slotAnswersConnectorThread(slot) ||
    slotReportsFailedWorker(slot, workers)
  ) {
    return true
  }
  const kind = nativeChatBotChatRowKind(slot.message)
  // Background updates, and resolved asks folded with them, are the coordination noise.
  if (kind === 'update' || slot.botUpdateKey !== undefined) {
    return false
  }
  // Cards that ask the owner to act (connector offers, setup, import plans) stay.
  if (kind === 'kept' && slot.message.role === 'system') {
    return true
  }
  if (kind === 'ask' || kind === 'hidden') {
    // An ask draws as its Needs you card unless resolved; item bookkeeping never draws.
    return kind === 'ask'
  }
  const rows = slotMessages(slot)
  if (rows.some(isPersonPrompt)) {
    return true
  }
  if (slot.message.queued || slot.message.unsent || slot.message.automationRunNotStarted) {
    return true
  }
  if (slot.receipt !== undefined) {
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
  /** The coordination turns the view hid, including ones whose opener a fold moved into an
   *  earlier turn's slot. */
  hiddenTurnKeys: ReadonlySet<string>
}

/** A kept row of a hidden turn without that turn's bar, diff or opened-PR cards. */
function withoutHiddenTurnChrome(slot: NativeChatTranscriptSlot): NativeChatTranscriptSlot {
  return slot.status !== undefined ||
    slot.turnDiff !== undefined ||
    slot.openedPullRequests !== undefined
    ? { ...slot, status: undefined, turnDiff: undefined, openedPullRequests: undefined }
    : slot
}

/** The slots "My conversation" draws. Turns no coordination row opened stay as they are, apart
 *  from coordination rows that landed inside them. */
export function nativeChatMyConversationSlots(
  slots: NativeChatTranscriptSlot[],
  /** Rows drawn after a message (a worker's approval receipt): their anchor message stays. */
  anchoredMessageIds?: ReadonlySet<string>,
  /** The chat's workers, which tell a failed worker's report from other worker mail. */
  workers: readonly OrchestrationSessionWorker[] = []
): NativeChatConversationFilterResult {
  const personTurns = new Set<string>()
  const coordinationTurns = new Set<string>()
  slots.forEach((slot, index) => {
    if (slot.kind !== 'message') {
      return
    }
    const rows = slotMessages(slot)
    if (slot.turnKey !== undefined && rows.some(isPersonPrompt)) {
      personTurns.add(slot.turnKey)
    }
    const openerAt = rows.findIndex(opensCoordination)
    if (openerAt === -1) {
      return
    }
    // A fold can start in an earlier turn and hold a later turn's mail opener. Each opener marks its
    // own turn: the fold's turn only when the fold's own message or a member from that turn opens
    // coordination, so a later turn's mail folded behind a worker start does not hide the earlier
    // turn. Mail folded within the fold's own turn does not make the next turn coordination.
    const updates = slot.updates ?? []
    if (slot.turnKey !== undefined) {
      const headOpens =
        slot.updateTurnKeys === undefined ||
        opensCoordination(slot.message) ||
        updates.some(
          (member, memberIndex) =>
            opensCoordination(member) &&
            (slot.updateTurnKeys?.[memberIndex] === undefined ||
              slot.updateTurnKeys?.[memberIndex] === slot.turnKey)
        ) ||
        [...(slot.itemNotes ?? []), ...(slot.workRun ?? [])].some(opensCoordination)
      if (headOpens) {
        coordinationTurns.add(slot.turnKey)
      }
    }
    updates.forEach((member, memberIndex) => {
      const memberTurn = slot.updateTurnKeys?.[memberIndex]
      if (
        memberIndex > 0 &&
        opensCoordination(member) &&
        memberTurn !== undefined &&
        memberTurn !== slot.turnKey
      ) {
        coordinationTurns.add(memberTurn)
      }
    })
    // Without the fold members' turns, a coordination row past the slot's own message may open the
    // next turn, whose rows follow.
    if (slot.updateTurnKeys === undefined && (openerAt > 0 || rows[0] !== slot.message)) {
      const next = slots.slice(index + 1).find((later) => later.turnKey !== slot.turnKey)
      if (next?.turnKey !== undefined) {
        coordinationTurns.add(next.turnKey)
      }
    }
  })
  const hidden = new Set([...coordinationTurns].filter((key) => !personTurns.has(key)))
  const touched = new Set<string>()
  const kept: NativeChatTranscriptSlot[] = []
  for (const slot of slots) {
    const turn = slot.turnKey
    if (turn === undefined || !hidden.has(turn)) {
      // Coordination rows that landed inside a person's turn (a steer into a worker's turn, mail
      // folded across turns) still leave the view.
      if (
        slot.kind === 'message' &&
        isCoordinationRow(slot) &&
        !slot.needsYou?.length &&
        !slotAnswersConnectorThread(slot) &&
        !slotReportsFailedWorker(slot, workers) &&
        !slotMessages(slot).some((row) => anchoredMessageIds?.has(row.id))
      ) {
        touched.add(turn ?? slot.message.id)
        continue
      }
      kept.push(slot)
      continue
    }
    if (slot.kind === 'subagent') {
      touched.add(turn)
      continue
    }
    if (slotMessages(slot).some((row) => anchoredMessageIds?.has(row.id))) {
      // The receipt stays on its anchor row, but the hidden turn's bar, diff and PR cards do not.
      kept.push(withoutHiddenTurnChrome(slot))
      if (slot.status !== undefined || slot.turnDiff !== undefined) {
        touched.add(turn)
      }
      continue
    }
    if (keepsInHiddenTurn(slot, workers)) {
      kept.push(withoutHiddenTurnChrome(slot))
      if (slot.status !== undefined || slot.turnDiff !== undefined) {
        touched.add(turn)
      }
      continue
    }
    touched.add(turn)
  }
  return { slots: kept, hiddenTurns: touched.size, hiddenTurnKeys: hidden }
}
