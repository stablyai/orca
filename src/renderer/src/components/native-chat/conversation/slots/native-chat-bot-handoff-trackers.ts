// A turn that sends requests to two or more bots draws them as one tracker in the first one's slot
// (`handoffs`, oldest first); the others leave their own slots. Only plain request rows join, so a
// row carrying a turn bar, a receipt or a diff keeps it. The host leaves Orca's request rows out of
// its turns, so each belongs to the turn of the row before it.
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatTrackedBotRequest } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { NATIVE_CHAT_ONE_LINE_ROW_PX } from '../../viewport/virtualization/native-chat-row-height-estimate'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'

/** A drawn request to a bot with nothing else in its slot. */
function isTrackedRequest(slot: NativeChatTranscriptSlot): slot is NativeChatMessageSlot {
  return (
    slot.kind === 'message' &&
    slot.drawsMessage &&
    !slot.folded &&
    slot.leaving === undefined &&
    slot.receipt === undefined &&
    slot.status === undefined &&
    slot.turnDiff === undefined &&
    slot.openedPullRequests === undefined &&
    slot.workRun === undefined &&
    slot.itemNotes === undefined &&
    slot.needsYou === undefined &&
    nativeChatTrackedBotRequest(slot.message) !== null
  )
}

/** Requests one turn sent to two or more bots draw as one tracker in the first one's slot. */
export function nativeChatBotHandoffTrackers(
  slots: NativeChatTranscriptSlot[],
  typography: NativeChatTranscriptSlotsInput['typography']
): NativeChatTranscriptSlot[] {
  const byTurn = new Map<string, NativeChatMessageSlot[]>()
  let turn: string | undefined
  for (const slot of slots) {
    if (slot.kind === 'message' && slot.turnKey !== undefined) {
      turn = slot.turnKey
    }
    if (turn === undefined || !isTrackedRequest(slot)) {
      continue
    }
    const members = byTurn.get(turn)
    if (members) {
      members.push(slot)
    } else {
      byTurn.set(turn, [slot])
    }
  }
  const heads = new Map<NativeChatTranscriptSlot, readonly NativeChatMessage[]>()
  const joined = new Set<NativeChatTranscriptSlot>()
  for (const members of byTurn.values()) {
    if (members.length < 2) {
      continue
    }
    heads.set(
      members[0]!,
      members.map((member) => member.message)
    )
    for (const member of members.slice(1)) {
      joined.add(member)
    }
  }
  if (!heads.size) {
    return slots
  }
  return slots.flatMap((slot): NativeChatTranscriptSlot[] => {
    if (joined.has(slot)) {
      return []
    }
    const handoffs = heads.get(slot)
    // Closed, a tracker is its one summary line.
    return handoffs && slot.kind === 'message'
      ? [
          {
            ...slot,
            handoffs,
            estimatedHeight: NATIVE_CHAT_ONE_LINE_ROW_PX * (typography?.spacingScale ?? 1)
          }
        ]
      : [slot]
  })
}
