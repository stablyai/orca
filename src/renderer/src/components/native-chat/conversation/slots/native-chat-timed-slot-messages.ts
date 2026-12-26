import type { TimedRowMessages } from '../../../../../../shared/native-chat/transcript/native-chat-timed-row-anchors'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'

export function timedSlotMessages(slots: readonly NativeChatTranscriptSlot[]): TimedRowMessages {
  return {
    length: slots.length,
    at(index) {
      const slot = slots[index]
      return slot?.kind === 'message' ? slot.message : undefined
    }
  }
}
