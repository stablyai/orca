import { NATIVE_CHAT_IMAGE_OPERATION_PRESENTATION } from '#shared/native-chat/transcript/images/native-chat-generated-image'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'
import { nativeChatBotTimedAnchors } from './native-chat-bot-chat-folds'
import { nativeChatMessageSlotHeight } from './native-chat-message-slot-height'
import { timedSlotMessages } from './native-chat-timed-slot-messages'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'

// Bound each strip so a long inspection still virtualizes.
const IMAGES_PER_STRIP = 8

function isImageView(slot: NativeChatTranscriptSlot): slot is NativeChatMessageSlot {
  if (slot.kind !== 'message' || !slot.drawsMessage || slot.receipt || slot.leaving) {
    return false
  }
  const { role, blocks } = slot.message
  return (
    role === 'assistant' &&
    blocks[0]?.type === 'text' &&
    blocks[0].presentation === NATIVE_CHAT_IMAGE_OPERATION_PRESENTATION &&
    blocks[1]?.type === 'image-ref' &&
    blocks.every((block, i) => i < 2 || block.type === 'tool-call' || block.type === 'tool-result')
  )
}

export function nativeChatImageViewSlots(
  slots: NativeChatTranscriptSlot[],
  { timedRows, typography }: Pick<NativeChatTranscriptSlotsInput, 'timedRows' | 'typography'>
): NativeChatTranscriptSlot[] {
  let result: NativeChatTranscriptSlot[] | undefined
  let anchors: ReadonlySet<string | null> | undefined
  for (let i = 0; i < slots.length; i++) {
    const start = i
    const first = slots[i]!
    if (!isImageView(first)) {
      result?.push(first)
      continue
    }
    let last = first
    const views = [first.message]
    // A following command folds into the last view. Keep it below the strip and end the group there.
    while (last.message.blocks.length === 2 && views.length < IMAGES_PER_STRIP) {
      const next = slots[i + 1]
      if (
        !next ||
        !isImageView(next) ||
        first.section !== next.section ||
        next.status ||
        last.turnDiff ||
        last.openedPullRequests ||
        first.turnKey !== next.turnKey ||
        first.message.agentId !== next.message.agentId
      ) {
        break
      }
      anchors ??= nativeChatBotTimedAnchors(timedSlotMessages(slots), timedRows)
      if (anchors.has(last.message.id)) {
        break
      }
      views.push(next.message)
      last = next
      i++
    }
    if (last === first) {
      result?.push(first)
      continue
    }
    // Keep the first virtual key, but actions and the unread boundary belong to the last view.
    result ??= slots.slice(0, start)
    const strip: NativeChatMessageSlot = {
      ...last,
      status: first.status,
      statusAbove: first.statusAbove,
      imageViewIds: views.map((view) => view.id),
      message: {
        ...last.message,
        blocks: [
          first.message.blocks[0]!,
          ...views.map((view) => view.blocks[1]!),
          ...last.message.blocks.slice(2)
        ]
      }
    }
    strip.estimatedHeight = nativeChatMessageSlotHeight(strip.message, strip, typography)
    result.push(strip)
  }
  return result ?? slots
}
