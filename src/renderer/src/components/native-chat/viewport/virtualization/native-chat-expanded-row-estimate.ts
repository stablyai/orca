import { isToolCallBlock, type NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { isNativeChatThought } from '#shared/native-chat/transcript/row-content/native-chat-narration'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  nativeChatBotFoldDisclosureKey,
  nativeChatToolRunDisclosureKey
} from '../../messages/disclosure/native-chat-disclosure-keys'

/** A tool line's `min-h-6.5`; measured rows replace it. */
export const NATIVE_CHAT_RUN_MEMBER_ESTIMATE_PX = 26

export type NativeChatDisclosureReader = (key: string) => boolean | undefined

function toolRunMemberCount(messages: readonly NativeChatMessage[]): number {
  return messages.reduce(
    (count, message) =>
      count + (isNativeChatThought(message) ? 1 : message.blocks.filter(isToolCallBlock).length),
    0
  )
}

/** A slot's height with its tool run or update fold as the reader left it. Opened members are not
 *  capped: a long run really is that tall, and a short estimate moves the page when it mounts. */
export function estimateNativeChatSlotHeight(
  slot: NativeChatTranscriptSlot,
  isDisclosed: NativeChatDisclosureReader
): number {
  if (slot.kind !== 'message' || !slot.drawsMessage) {
    return slot.estimatedHeight
  }
  const { message, updates, botUpdateKey, workRun, estimatedHeight } = slot
  const isOpen = isDisclosed(
    updates && botUpdateKey
      ? nativeChatBotFoldDisclosureKey(botUpdateKey)
      : nativeChatToolRunDisclosureKey(message.id, false)
  )
  if (!isOpen) {
    return estimatedHeight
  }
  const members = updates?.length ?? toolRunMemberCount(workRun ?? [message])
  return estimatedHeight + members * NATIVE_CHAT_RUN_MEMBER_ESTIMATE_PX
}
