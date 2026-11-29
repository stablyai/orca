// A compaction row draws its own short rules, so a turn's bar drawn right above it leaves out its
// rule: two lines would otherwise stack one on top of the other.
import { isNativeChatCompactionBoundary } from '../../../../../../shared/native-chat/native-chat-context-usage'
import type { NativeChatRowTypography } from '../../viewport/virtualization/native-chat-row-height-estimate'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'

/** How far the compaction row is pulled up toward the bar above it, as NativeChatWorkingStatus's `-mb-2` draws it. */
export const NATIVE_CHAT_BAR_OVER_COMPACTION_PULL_PX = 8

/** Whether the slot draws a compaction row first: a slot that opens with its own bar draws that
 *  bar above the row, unless `ownBar` asks about the slot whose bar that is. */
function opensOnCompaction(slot: NativeChatTranscriptSlot | undefined, ownBar: boolean): boolean {
  return (
    slot?.kind === 'message' &&
    (ownBar || slot.status === undefined || slot.statusAbove !== true) &&
    slot.drawsMessage &&
    slot.receipt === undefined &&
    slot.leaving !== 'row' &&
    isNativeChatCompactionBoundary(slot.message)
  )
}

/** Sets `barMeetsCompaction` on each slot whose turn bar is drawn directly above a compaction row:
 *  the bar above its own compaction row, or the bar under a row whose next slot is one. The bar
 *  pulls that row up close under it, so the slot's estimate is shortened by the same amount. */
export function markNativeChatBarsOverCompaction(
  slots: readonly NativeChatTranscriptSlot[],
  typography?: NativeChatRowTypography
): void {
  for (const [index, slot] of slots.entries()) {
    // A fading bar's wrapper clips its overhang, so it keeps its rule and gap.
    if (slot.kind !== 'message' || slot.status === undefined || slot.leaving !== undefined) {
      continue
    }
    // Under its row, the bar is followed by the turn's diff and pull request card when it has them.
    const meets =
      slot.statusAbove === true
        ? opensOnCompaction(slot, true)
        : slot.turnDiff === undefined &&
          slot.openedPullRequests === undefined &&
          opensOnCompaction(slots[index + 1], false)
    if (meets) {
      slot.barMeetsCompaction = true
      slot.estimatedHeight -=
        NATIVE_CHAT_BAR_OVER_COMPACTION_PULL_PX * (typography?.spacingScale ?? 1)
    }
  }
}
