import type { VirtualItem } from '@tanstack/react-virtual'
import { isToolCallBlock, type NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatDiffReveal } from '#shared/native-chat/tools/native-chat-turn-diffs'
import { isNativeChatThought } from '#shared/native-chat/transcript/row-content/native-chat-narration'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  nativeChatBotFoldDisclosureKey,
  nativeChatToolRunDisclosureKey
} from '../../messages/disclosure/native-chat-disclosure-keys'

/** A tool line's `min-h-6.5`, which an opened list also holds for members it has yet to draw. */
export const NATIVE_CHAT_RUN_MEMBER_ESTIMATE_PX = 26

/** What rows remember of being opened, read when a height is asked for. */
export type NativeChatDisclosureReader = {
  read: (key: string) => boolean | undefined
  toolRunMeasurements: ReadonlyMap<string, readonly VirtualItem[]>
}

function membersHeight(measured: readonly VirtualItem[] | undefined, count: number): number {
  const last = measured?.at(-1)
  return last
    ? last.end + Math.max(0, count - last.index - 1) * NATIVE_CHAT_RUN_MEMBER_ESTIMATE_PX
    : count * NATIVE_CHAT_RUN_MEMBER_ESTIMATE_PX
}

function toolRunMemberCount(messages: readonly NativeChatMessage[]): number {
  return messages.reduce(
    (count, message) =>
      count +
      (isNativeChatThought(message) ? 1 : message.blocks.filter((b) => isToolCallBlock(b)).length),
    0
  )
}

/** A slot's height with its tool run or update fold as the reader left it. Opened members are not
 *  capped: a long run really is that tall, and a short estimate moves the page when it mounts. */
export function estimateNativeChatSlotHeight(
  slot: NativeChatTranscriptSlot,
  disclosures: NativeChatDisclosureReader,
  {
    expandSignal,
    revealedDiff
  }: { expandSignal: boolean; revealedDiff: NativeChatDiffReveal | null }
): number {
  if (
    slot.kind !== 'message' ||
    !slot.drawsMessage ||
    slot.receipt ||
    slot.needsYou ||
    slot.itemNotes
  ) {
    return slot.estimatedHeight
  }
  const { message, updates, workRun, estimatedHeight } = slot
  if (updates) {
    const key = nativeChatBotFoldDisclosureKey(slot.botUpdateKey ?? message.id)
    return disclosures.read(key)
      ? estimatedHeight + membersHeight(disclosures.toolRunMeasurements.get(key), updates.length)
      : estimatedHeight
  }
  const members = workRun ?? [message]
  const reveal =
    revealedDiff && members.some(({ id }) => id === revealedDiff.messageId) ? revealedDiff : null
  const key = nativeChatToolRunDisclosureKey(message.id, expandSignal, reveal?.requestId)
  if (!(disclosures.read(key) ?? (reveal !== null || expandSignal))) {
    return estimatedHeight
  }
  const count = toolRunMemberCount(members)
  return count === 0
    ? estimatedHeight
    : estimatedHeight + membersHeight(disclosures.toolRunMeasurements.get(message.id), count)
}
