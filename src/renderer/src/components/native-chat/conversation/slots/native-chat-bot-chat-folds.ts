// A bot's chat folds back-to-back background updates into one row (`updates`, oldest first, the first
// row included). The fold keeps its first row's slot, so a lone update turns into the fold in place
// when a second arrives, and its open state is keyed by the oldest row it holds (`nativeChatBotFoldKey`),
// which survives a merge that replaces its first row. Anything that isn't an update (the owner's words,
// the bot's turns and bars, receipts, diffs, Needs you cards, failures) ends the fold.
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { agentMessageSessionWorker } from '../../../../../../shared/agent-session/view/messages/agent-message-dispatch'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import { mailNoticeMessageIds } from '../../../../../../shared/bots/requests/bot-request-card-view'
import {
  anchorNativeChatTimedRows,
  type TimedRowMessages
} from '../../../../../../shared/native-chat/transcript/native-chat-timed-row-anchors'
import {
  nativeChatBotChatRowKind,
  nativeChatBotNoteAskedItems,
  type NativeChatBotAskedItem
} from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { NATIVE_CHAT_ONE_LINE_ROW_PX } from '../../viewport/virtualization/native-chat-row-height-estimate'
import { nativeChatMessageSlotHeight } from './native-chat-message-slot-height'
import { timedSlotMessages } from './native-chat-timed-slot-messages'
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
  /** A fold taking the place of its lone first row, which fades out over it. */
  replacesRow?: boolean
}

function failedWorker(
  message: NativeChatMessage,
  workers: readonly OrchestrationSessionWorker[]
): boolean {
  return (
    message.from !== undefined && agentMessageSessionWorker(message, workers)?.state === 'failed'
  )
}

/** A drawn background update with nothing of its own around it (a diff, a receipt, a bar that stays). */
export function nativeChatSlotIsBotUpdate(
  slot: NativeChatTranscriptSlot,
  workers: readonly OrchestrationSessionWorker[],
  resolvedAskMessageIds?: ReadonlySet<string>
): slot is NativeChatMessageSlot {
  if (
    slot.kind !== 'message' ||
    !slot.drawsMessage ||
    slot.folded ||
    slot.leaving === 'row' ||
    slot.receipt !== undefined ||
    (slot.status !== undefined && slot.leaving !== 'bar') ||
    slot.turnDiff !== undefined ||
    slot.openedPullRequests !== undefined ||
    slot.workRun !== undefined ||
    slot.itemNotes !== undefined ||
    slot.needsYou !== undefined
  ) {
    return false
  }
  const { message } = slot
  const kind = nativeChatBotChatRowKind(message)
  return (
    (kind === 'update' || (kind === 'ask' && resolvedAskMessageIds?.has(message.id) === true)) &&
    !failedWorker(message, workers)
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

/** How drawn slots group: item asks draw as Needs you cards everywhere, and a bot's chat folds its
 *  background updates. */
export function nativeChatGroupedSlots(
  slots: readonly NativeChatTranscriptSlot[],
  input: Pick<
    NativeChatTranscriptSlotsInput,
    | 'botChat'
    | 'workers'
    | 'typography'
    | 'foldedRequestMail'
    | 'resolvedAskMessageIds'
    | 'timedRows'
    | 'unfoldBotUpdates'
  >
): NativeChatTranscriptSlot[] {
  const withQuestions = slots.map((slot) => {
    if (slot.kind !== 'message' || !slot.drawsMessage || !slot.message.botItemNote) {
      return slot
    }
    const needsYou = nativeChatBotNoteAskedItems(slot.message.botItemNote)
    if (!needsYou.length) {
      return slot
    }
    if (input.botChat && input.resolvedAskMessageIds?.has(slot.message.id)) {
      return slot
    }
    const next = { ...slot, needsYou }
    return {
      ...next,
      estimatedHeight: nativeChatMessageSlotHeight(next.message, next, input.typography)
    }
  })
  if (!input.botChat) {
    return withQuestions
  }
  return nativeChatBotChatFolds(withQuestions, input.workers ?? [], input)
}

const NO_TIMED_ANCHORS: ReadonlySet<string | null> = new Set()

export function nativeChatBotTimedAnchors(
  messages: TimedRowMessages,
  timedRows: NativeChatTranscriptSlotsInput['timedRows']
): ReadonlySet<string | null> {
  if (!timedRows?.length) {
    return NO_TIMED_ANCHORS
  }
  const anchors = new Set<string | null>()
  for (const [, id] of anchorNativeChatTimedRows(messages, timedRows)) {
    anchors.add(id)
  }
  return anchors
}

export function isHiddenBotRequestMail(
  message: NativeChatMessage,
  foldedRequestMail: ReadonlySet<string> | undefined
): boolean {
  const ids = foldedRequestMail?.size ? mailNoticeMessageIds(message.from) : []
  return ids.length > 0 && ids.every((id) => foldedRequestMail?.has(id))
}

/** Slots with each run of two or more updates folded into its first; a lone update stays plain. */
export function nativeChatBotChatFolds(
  slots: readonly NativeChatTranscriptSlot[],
  workers: readonly OrchestrationSessionWorker[],
  {
    timedRows,
    foldedRequestMail,
    resolvedAskMessageIds,
    unfoldBotUpdates,
    typography
  }: Pick<
    NativeChatTranscriptSlotsInput,
    'timedRows' | 'foldedRequestMail' | 'resolvedAskMessageIds' | 'unfoldBotUpdates' | 'typography'
  > = {}
): NativeChatTranscriptSlot[] {
  const timedAnchors = timedRows?.length
    ? nativeChatBotTimedAnchors(timedSlotMessages(slots), timedRows)
    : NO_TIMED_ANCHORS
  const result: NativeChatTranscriptSlot[] = []
  let members: NativeChatMessageSlot[] = []
  // A fading turn counts as gone, so updates fold across it at once; what the fold takes in goes with it.
  let fading: NativeChatMessageSlot[] = []
  // How many updates drew together before the fading turn let more in.
  let before: number | undefined
  const flush = (): void => {
    if (members.length > 1) {
      // A row still fading is not in the fold yet, except that a lone row needs a second to become one.
      const shown = before !== undefined && before > 1 ? members.slice(0, before) : members
      result.push({ ...foldSlot(shown, typography), replacesRow: before === 1 })
    } else if (members.length === 1) {
      const sole = members[0]!
      result.push({ ...sole, botUpdateKey: oldestId(sole.message) })
    }
    result.push(...fading)
    members = []
    fading = []
    before = undefined
  }
  for (const slot of slots) {
    if (slot.kind === 'message' && slot.leaving === 'row' && members.length > 0) {
      fading.push(slot)
      continue
    }
    if (
      nativeChatSlotIsBotUpdate(slot, workers, resolvedAskMessageIds) &&
      !timedAnchors.has(slot.message.id)
    ) {
      const hidden = !unfoldBotUpdates && isHiddenBotRequestMail(slot.message, foldedRequestMail)
      const joins = members.length > 0 && (fading.length > 0 || members.at(-1)?.leaving === 'bar')
      if (
        slot.leaving === 'bar'
          ? hidden || (!unfoldBotUpdates && members.length > 0)
          : joins && !hidden
      ) {
        fading.push({ ...slot, leaving: 'row' })
        before ??= hidden ? undefined : members.length
      }
      if (hidden) {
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
