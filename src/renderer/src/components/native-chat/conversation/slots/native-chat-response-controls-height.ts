// Every assistant response draws its action row in flow (`mt-3.5` + `h-5`) under its words.

import {
  type NativeChatRowTypography,
  nativeChatRowContentMetrics,
  nativeChatRowHeightWithControls
} from '../../viewport/virtualization/native-chat-row-height-estimate'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'

/** Whether the row draws response controls, as far as its estimate can tell without its words. */
function slotHoldsControls(
  slot: NativeChatMessageSlot,
  typography: NativeChatRowTypography | undefined
): boolean {
  if (slot.receipt !== undefined || (slot.activeTurnIsWorking && !slot.awaitsReader)) {
    return false
  }
  // Outside a turn every worded response holds its own, unless the agent's next step follows.
  return (
    slot.endsResponse ??
    (slot.continuesTurn !== true &&
      nativeChatRowContentMetrics(slot.message, typography).textLines > 0)
  )
}

/** Charge the action row to the estimate of each agent row that holds it. Runs after
 *  `endsResponse` and `continuesTurn` are known. */
export function chargeNativeChatResponseControls(
  drawn: readonly NativeChatTranscriptSlot[],
  typography?: NativeChatRowTypography
): void {
  for (const slot of drawn) {
    if (
      slot.kind === 'message' &&
      slot.drawsMessage &&
      slot.message.role === 'assistant' &&
      slotHoldsControls(slot, typography)
    ) {
      slot.estimatedHeight = nativeChatRowHeightWithControls(slot.estimatedHeight, typography)
    }
  }
}
