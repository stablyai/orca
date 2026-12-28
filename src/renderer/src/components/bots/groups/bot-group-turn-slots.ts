import { shallow } from '@/store/shallow'
import type { NativeChatTranscriptSlot } from '../../native-chat/conversation/slots/native-chat-transcript-slots'

// The transcript builds new slots on each update. Preserve finished rows when every field matches.
export function createBotGroupTurnSlots() {
  let previous: NativeChatTranscriptSlot[] = []
  return (slots: readonly NativeChatTranscriptSlot[]): NativeChatTranscriptSlot[] => {
    previous = slots.map((slot, index) => {
      // A room turn draws its status in its own header.
      const row = slot.kind === 'message' && slot.status ? { ...slot, status: undefined } : slot
      const prior = previous[index]
      return prior && shallow(prior, row) ? prior : row
    })
    return previous
  }
}
