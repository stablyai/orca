// A turn's bar heads the block below it. Its work rows and a compaction row (which closes the turn
// and draws its own short rules) sit the small gap under it; anything else keeps the block gap.
import { isNativeChatCompactionBoundary } from '../../../../../../shared/native-chat/native-chat-context-usage'
import {
  type NativeChatRowTypography,
  nativeChatMetricsDrawOnlyWork,
  nativeChatRowContentMetrics
} from '../../viewport/virtualization/native-chat-row-height-estimate'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'
import { nativeChatSlotEndsOnBar } from './native-chat-activity-row-joins'

/** How far what follows the bar is pulled up toward it, as NativeChatWorkingStatus's `-mb-2` draws it:
 *  the block gap less the small gap. */
export const NATIVE_CHAT_TURN_BAR_JOIN_PULL_PX = 8

/** Whether the slot's first drawn row is a compaction row or, in `turnKey`, a work row: a slot that
 *  opens with its own bar draws that bar above the row, unless `ownBar` asks about the slot whose bar that is. */
function opensJoined(
  slot: NativeChatTranscriptSlot | undefined,
  ownBar: boolean,
  turnKey: string | undefined,
  typography: NativeChatRowTypography | undefined
): boolean {
  if (
    slot?.kind !== 'message' ||
    !(ownBar || slot.status === undefined || slot.statusAbove !== true) ||
    !slot.drawsMessage ||
    slot.receipt !== undefined ||
    slot.leaving === 'row'
  ) {
    return false
  }
  if (isNativeChatCompactionBoundary(slot.message)) {
    return true
  }
  return (
    slot.turnKey === turnKey &&
    slot.itemNotes === undefined &&
    slot.updates === undefined &&
    slot.needsYou === undefined &&
    nativeChatMetricsDrawOnlyWork(nativeChatRowContentMetrics(slot.message, typography))
  )
}

/** Whether the row draws its bar's join (`-mb-2`): a bar above its own drawn row always does; a bar
 *  that ends its row does only when no timed row or "New" line is drawn between it and the next row. */
export function nativeChatBarDrawsJoin(
  slot: Pick<NativeChatMessageSlot, 'barJoinsBelow' | 'statusAbove' | 'drawsMessage'>,
  between: { newRowsMarkerBelow: boolean; timedRowsBelow: boolean }
): boolean {
  if (slot.barJoinsBelow !== true) {
    return false
  }
  if (slot.statusAbove === true && slot.drawsMessage) {
    return true
  }
  return !between.newRowsMarkerBelow && !between.timedRowsBelow
}

/** Sets `barJoinsBelow` on each slot whose turn bar is drawn directly above a work or compaction
 *  row: the bar above its own row, or the bar under a row whose next slot opens on one. The bar
 *  pulls that row up close under it, so the slot's estimate is shortened by the same amount. */
export function markNativeChatTurnBarJoins(
  slots: readonly NativeChatTranscriptSlot[],
  typography?: NativeChatRowTypography
): void {
  for (const [index, slot] of slots.entries()) {
    // A fading bar's wrapper clips its overhang, so it keeps its gap.
    if (slot.kind !== 'message' || slot.status === undefined || slot.leaving !== undefined) {
      continue
    }
    // Under its row, the bar is followed by the turn's diff and pull request card when it has them.
    const joins =
      slot.statusAbove === true && slot.drawsMessage
        ? opensJoined(slot, true, slot.turnKey, typography)
        : nativeChatSlotEndsOnBar(slot) &&
          opensJoined(slots[index + 1], false, slot.turnKey, typography)
    if (joins) {
      slot.barJoinsBelow = true
      slot.estimatedHeight -= NATIVE_CHAT_TURN_BAR_JOIN_PULL_PX * (typography?.spacingScale ?? 1)
    }
  }
}
