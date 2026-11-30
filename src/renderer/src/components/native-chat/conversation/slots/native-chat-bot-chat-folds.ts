// A bot's chat folds back-to-back background updates into one row (`updates`, oldest first, the first
// row included). The fold keeps its first row's slot, so a lone update turns into the fold in place
// when a second arrives, and its open state is keyed by the oldest row it holds (`nativeChatBotFoldKey`),
// which survives a merge that replaces its first row. Anything that isn't an update (the owner's words,
// the bot's turns and bars, receipts, diffs, Needs you cards, failures) ends the fold.
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { mergedRunFailures } from '../../../../../../shared/native-chat/transcript/events/native-chat-event-plan'
import { agentMessageSessionWorker } from '../../../../../../shared/agent-session/view/messages/agent-message-dispatch'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import type { BotItemNoteItem } from '../../../../../../shared/bots/bot-item-note'
import {
  nativeChatBotChatRowKind,
  nativeChatBotNoteAskedItems
} from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatBotItemNoteClusters } from '../../bot-items/native-chat-bot-item-note-clusters'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'

/** What a bot's chat adds to a message slot. */
export type BotChatSlotFields = {
  /** Back-to-back background updates folded into one row, oldest first, with the slot's message as
   *  the first. Two or more; a lone update has none. */
  updates?: readonly NativeChatMessage[]
  /** The items this note asked the owner about, drawn as Needs you cards. */
  needsYou?: readonly BotItemNoteItem[]
}

function failedWorker(
  message: NativeChatMessage,
  workers: readonly OrchestrationSessionWorker[]
): boolean {
  return (
    message.from !== undefined && agentMessageSessionWorker(message, workers)?.state === 'failed'
  )
}

/** A drawn background update with nothing of its own around it (a bar, a diff, a receipt). */
export function nativeChatSlotIsBotUpdate(
  slot: NativeChatTranscriptSlot,
  workers: readonly OrchestrationSessionWorker[]
): slot is NativeChatMessageSlot {
  if (
    slot.kind !== 'message' ||
    !slot.drawsMessage ||
    slot.folded ||
    slot.leaving !== undefined ||
    slot.receipt !== undefined ||
    slot.status !== undefined ||
    slot.turnDiff !== undefined ||
    slot.openedPullRequests !== undefined ||
    slot.workRun !== undefined ||
    slot.itemNotes !== undefined ||
    slot.needsYou !== undefined
  ) {
    return false
  }
  const { message } = slot
  return (
    nativeChatBotChatRowKind(message) === 'update' &&
    !failedWorker(message, workers) &&
    mergedRunFailures(message) === undefined
  )
}

/** The oldest row a member stands for: itself, or the earliest row the Dispatch merge folded into it. */
function oldestId(message: NativeChatMessage): string {
  return message.mergedEvents?.at(-1)?.id ?? message.id
}

/** What a fold's open state is kept by: its oldest row, which no later arrival or merge replaces. */
export function nativeChatBotFoldKey(updates: readonly NativeChatMessage[]): string {
  return `bot-fold:${oldestId(updates[0]!)}`
}

/** How many rows a fold stands for, the ones the Dispatch merge already folded into its members too. */
export function nativeChatBotFoldCount(updates: readonly NativeChatMessage[]): number {
  return updates.reduce((sum, member) => sum + 1 + (member.mergedEvents?.length ?? 0), 0)
}

function foldSlot(members: readonly NativeChatMessageSlot[]): NativeChatMessageSlot {
  const head = members[0]!
  return {
    ...head,
    updates: members.map((member) => member.message),
    trailingRun: members.some((member) => member.trailingRun),
    // Folded, it is one line, as its first row was.
    estimatedHeight: head.estimatedHeight
  }
}

/** A drawn ask note's slot as its Needs you cards. */
function withNeedsYou(slot: NativeChatTranscriptSlot): NativeChatTranscriptSlot {
  const note = slot.kind === 'message' && slot.drawsMessage ? slot.message.botItemNote : undefined
  const needsYou = note ? nativeChatBotNoteAskedItems(note) : []
  return needsYou.length > 0 ? { ...(slot as NativeChatMessageSlot), needsYou } : slot
}

/** How drawn slots group: a bot's chat shows its asks as cards and folds its background updates;
 *  elsewhere quiet item notes cluster. */
export function nativeChatGroupedSlots(
  slots: readonly NativeChatTranscriptSlot[],
  input: Pick<NativeChatTranscriptSlotsInput, 'botChat' | 'workers' | 'typography'>
): NativeChatTranscriptSlot[] {
  return input.botChat
    ? nativeChatBotChatFolds(slots.map(withNeedsYou), input.workers ?? [])
    : nativeChatBotItemNoteClusters(slots, input.typography)
}

/** Which rows a bot's chat leaves to the item page: item notes that ask nothing. Same length and
 *  order as `messages`; a left-out row draws nothing, though its turn's bar still does. */
export function nativeChatBotChatShownRows<T extends readonly NativeChatMessage[]>(
  messages: T
): T | NativeChatMessage[] {
  if (!messages.some((message) => nativeChatBotChatRowKind(message) === 'hidden')) {
    return messages
  }
  return messages.map((message) =>
    nativeChatBotChatRowKind(message) === 'hidden' ? leftOut(message) : message
  )
}

const leftOutRows = new WeakMap<NativeChatMessage, NativeChatMessage>()

function leftOut(message: NativeChatMessage): NativeChatMessage {
  let row = leftOutRows.get(message)
  if (!row) {
    row = { ...message, blocks: [], botItemNote: undefined }
    leftOutRows.set(message, row)
  }
  return row
}

/** Slots with each run of two or more updates folded into its first; a lone update stays plain. */
export function nativeChatBotChatFolds(
  slots: readonly NativeChatTranscriptSlot[],
  workers: readonly OrchestrationSessionWorker[]
): NativeChatTranscriptSlot[] {
  const result: NativeChatTranscriptSlot[] = []
  let members: NativeChatMessageSlot[] = []
  const flush = (): void => {
    if (members.length > 1) {
      result.push(foldSlot(members))
    } else if (members.length === 1) {
      result.push(members[0]!)
    }
    members = []
  }
  for (const slot of slots) {
    if (nativeChatSlotIsBotUpdate(slot, workers)) {
      members.push(slot)
      continue
    }
    flush()
    result.push(slot)
  }
  flush()
  return result
}
