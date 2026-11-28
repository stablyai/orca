// A compaction row draws its own short rules, so a turn's bar drawn right above it leaves out its
// rule: two lines would otherwise stack one on top of the other.
import { isNativeChatCompactionBoundary } from '../../../../../../shared/native-chat/native-chat-context-usage'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'

function drawsCompaction(slot: NativeChatTranscriptSlot | undefined): boolean {
  return (
    slot?.kind === 'message' &&
    slot.drawsMessage &&
    slot.receipt === undefined &&
    slot.leaving !== 'row' &&
    isNativeChatCompactionBoundary(slot.message)
  )
}

/** Sets `barMeetsCompaction` on each slot whose turn bar is drawn directly above a compaction row:
 *  the bar above its own compaction row, or the bar under a row whose next slot is one. */
export function markNativeChatBarsOverCompaction(slots: readonly NativeChatTranscriptSlot[]): void {
  for (const [index, slot] of slots.entries()) {
    if (slot.kind !== 'message' || slot.status === undefined) {
      continue
    }
    // Under its row, the bar is followed by the turn's diff and pull request card when it has them.
    const below =
      slot.statusAbove === true
        ? slot
        : slot.turnDiff === undefined && slot.openedPullRequests === undefined
          ? slots[index + 1]
          : undefined
    if (drawsCompaction(below)) {
      slot.barMeetsCompaction = true
    }
  }
}
