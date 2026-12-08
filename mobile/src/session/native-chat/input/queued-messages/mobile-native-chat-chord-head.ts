import { headSteerableQueuedMessageCard } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'
import type { MobileQueuedMessageInlineEditor } from './mobile-queued-message-edit-draft'

/** The card an empty Cmd/Ctrl+Enter presses, or null where it presses none. */
export function mobileNativeChatChordHeadId(
  {
    cards,
    steerHeld,
    agentWorking,
    editor
  }: {
    cards?: readonly MobileQueuedMessageCard[]
    steerHeld?: boolean
    agentWorking?: boolean
    editor?: MobileQueuedMessageInlineEditor
  },
  alternateSteers: boolean
): string | null {
  // Mid-turn only where the chord's other way is steer, or a second press would steer the card
  // the first one just queued; with no turn running the card's own Send (a paused queue after Stop).
  const steers = !steerHeld && (alternateSteers || !agentWorking)
  const head = cards && steers ? headSteerableQueuedMessageCard(cards) : null
  return head && editor?.messageId !== head.messageId ? head.messageId : null
}
