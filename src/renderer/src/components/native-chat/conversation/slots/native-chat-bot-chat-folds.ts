// A bot's chat folds back-to-back background updates into one row (`updates`, oldest first, the first
// row included). The fold keeps its first row's slot, so a lone update turns into the fold in place
// when a second arrives, and its open state is keyed by the oldest row it holds (`nativeChatBotFoldKey`),
// which survives a merge that replaces its first row. Anything that isn't an update (the owner's words,
// the bot's turns and bars, receipts, diffs, Needs you cards, failures) ends the fold.
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { mergedRunFailures } from '../../../../../../shared/native-chat/transcript/events/native-chat-event-plan'
import { agentMessageSessionWorker } from '../../../../../../shared/agent-session/view/messages/agent-message-dispatch'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import { mailNoticeMessageIds } from '../../../../../../shared/bots/bot-request-card-view'
import { anchorNativeChatTimedRows } from '../../../../../../shared/native-chat/transcript/native-chat-timed-row-anchors'
import {
  nativeChatBotChatRowKind,
  nativeChatBotNoteAskedItems,
  type NativeChatBotAskedItem
} from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatBotItemNoteClusters } from '../../bot-items/native-chat-bot-item-note-clusters'
import { NATIVE_CHAT_ONE_LINE_ROW_PX } from '../../viewport/virtualization/native-chat-row-height-estimate'
import { nativeChatMessageSlotHeight } from './native-chat-message-slot-height'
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
  needsYou?: readonly NativeChatBotAskedItem[]
  botUpdateKey?: string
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

export function botUpdateMemberIds(message: NativeChatMessage): string[] {
  return [message.id, ...(message.mergedEvents?.map((event) => event.id) ?? [])]
}

/** What a fold's open state is kept by: its oldest row, which no later arrival or merge replaces. */
export function nativeChatBotFoldKey(updates: readonly NativeChatMessage[]): string {
  return `bot-fold:${oldestId(updates[0]!)}`
}

/** How many rows a fold stands for, the ones the Dispatch merge already folded into its members too. */
export function nativeChatBotFoldCount(updates: readonly NativeChatMessage[]): number {
  return updates.reduce((sum, member) => sum + 1 + (member.mergedEvents?.length ?? 0), 0)
}

function foldSlot(
  members: readonly NativeChatMessageSlot[],
  typography: NativeChatTranscriptSlotsInput['typography']
): NativeChatMessageSlot {
  const head = members[0]!
  return {
    ...head,
    updates: members.map((member) => member.message),
    botUpdateKey: oldestId(head.message),
    trailingRun: members.some((member) => member.trailingRun),
    // Collapsed, a fold is one `h-6` line regardless of its members' body text.
    estimatedHeight: NATIVE_CHAT_ONE_LINE_ROW_PX * (typography?.spacingScale ?? 1)
  }
}

/** How drawn slots group: a bot's chat shows its asks as cards and folds its background updates;
 *  elsewhere quiet item notes cluster. */
export function nativeChatGroupedSlots(
  slots: readonly NativeChatTranscriptSlot[],
  input: Pick<
    NativeChatTranscriptSlotsInput,
    'botChat' | 'workers' | 'typography' | 'foldedRequestMail' | 'timedRows' | 'unfoldBotUpdates'
  >
): NativeChatTranscriptSlot[] {
  if (!input.botChat) {
    return nativeChatBotItemNoteClusters(slots, input.typography)
  }
  const withQuestions = slots.map((slot) => {
    if (slot.kind !== 'message' || !slot.drawsMessage || !slot.message.botItemNote) {
      return slot
    }
    const needsYou = nativeChatBotNoteAskedItems(slot.message.botItemNote)
    if (!needsYou.length) {
      return slot
    }
    const next = { ...slot, needsYou }
    return {
      ...next,
      estimatedHeight: nativeChatMessageSlotHeight(next.message, next, input.typography)
    }
  })
  return nativeChatBotChatFolds(withQuestions, input.workers ?? [], input)
}

export function nativeChatBotTimedAnchors(
  messages: readonly NativeChatMessage[],
  timedRows: NativeChatTranscriptSlotsInput['timedRows']
): ReadonlySet<string | null> {
  return new Set(
    timedRows?.length
      ? anchorNativeChatTimedRows(
          messages.flatMap((message) =>
            message.timestamp === null ? [] : [{ id: message.id, at: message.timestamp }]
          ),
          timedRows
        ).map(([, id]) => id)
      : []
  )
}

export function isHiddenBotRequestMail(
  message: NativeChatMessage,
  foldedRequestMail: ReadonlySet<string> | undefined
): boolean {
  const ids = foldedRequestMail?.size ? mailNoticeMessageIds(message.from) : []
  return ids.length > 0 && ids.every((id) => foldedRequestMail?.has(id))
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
  workers: readonly OrchestrationSessionWorker[],
  {
    timedRows,
    foldedRequestMail,
    unfoldBotUpdates,
    typography
  }: Pick<
    NativeChatTranscriptSlotsInput,
    'timedRows' | 'foldedRequestMail' | 'unfoldBotUpdates' | 'typography'
  > = {}
): NativeChatTranscriptSlot[] {
  const timedAnchors = nativeChatBotTimedAnchors(
    timedRows?.length
      ? slots.flatMap((slot) => (slot.kind === 'message' ? [slot.message] : []))
      : [],
    timedRows
  )
  const result: NativeChatTranscriptSlot[] = []
  let members: NativeChatMessageSlot[] = []
  const flush = (): void => {
    if (members.length > 1) {
      result.push(foldSlot(members, typography))
    } else if (members.length === 1) {
      const sole = members[0]!
      result.push({ ...sole, botUpdateKey: oldestId(sole.message) })
    }
    members = []
  }
  for (const slot of slots) {
    if (nativeChatSlotIsBotUpdate(slot, workers) && !timedAnchors.has(slot.message.id)) {
      if (!unfoldBotUpdates && isHiddenBotRequestMail(slot.message, foldedRequestMail)) {
        // The request card already shows this mail; skip it without splitting surrounding updates.
        continue
      }
      if (unfoldBotUpdates) {
        result.push({ ...slot, botUpdateKey: oldestId(slot.message) })
      } else {
        members.push(slot)
      }
      continue
    }
    flush()
    result.push(slot)
  }
  flush()
  // A merged lead can keep its own slot for its turn's bar; the virtual list needs one key per row.
  const claimed = new Set(
    result.flatMap((slot) => (slot.kind === 'message' ? [slot.message.id] : []))
  )
  return result.map((slot) => {
    if (slot.kind !== 'message' || !slot.botUpdateKey || slot.botUpdateKey === slot.message.id) {
      return slot
    }
    if (claimed.has(slot.botUpdateKey)) {
      return { ...slot, botUpdateKey: slot.message.id }
    }
    claimed.add(slot.botUpdateKey)
    return slot
  })
}

/** Keep the already-drawn key when an older page joins a fold or an event merge replaces its lead. */
export function retainBotUpdateKeys(
  slots: NativeChatTranscriptSlot[],
  previous: readonly NativeChatTranscriptSlot[]
): void {
  const previousByMember = new Map<string, string>()
  const previousFolds = new Map<string, readonly NativeChatMessage[]>()
  for (const slot of previous) {
    if (slot.kind !== 'message' || !slot.botUpdateKey) {
      continue
    }
    if (slot.updates) {
      previousFolds.set(slot.botUpdateKey, slot.updates)
    }
    for (const member of slot.updates ?? [slot.message]) {
      for (const id of botUpdateMemberIds(member)) {
        previousByMember.set(id, slot.botUpdateKey)
      }
    }
  }
  const canonical = new Set(
    slots.flatMap((slot) => (slot.kind === 'message' ? [slot.botUpdateKey ?? slot.message.id] : []))
  )
  const used = new Set<string>()
  for (const [index, slot] of slots.entries()) {
    if (slot.kind !== 'message' || !slot.botUpdateKey) {
      continue
    }
    const key =
      (slot.updates ?? [slot.message])
        .flatMap(botUpdateMemberIds)
        .map((id) => previousByMember.get(id))
        .find(
          (id) =>
            id !== undefined && !used.has(id) && (id === slot.botUpdateKey || !canonical.has(id))
        ) ?? slot.botUpdateKey
    used.add(key)
    const oldUpdates = previousFolds.get(key)
    const updates =
      oldUpdates &&
      slot.updates?.length === oldUpdates.length &&
      oldUpdates.every((item, at) => item === slot.updates?.[at])
        ? oldUpdates
        : slot.updates
    if (key !== slot.botUpdateKey || updates !== slot.updates) {
      slots[index] = { ...slot, botUpdateKey: key, updates }
    }
  }
}
