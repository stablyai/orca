import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  queuedMessageCardSteers,
  type QueuedMessageCard
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

/** Steer's or Send's label and tooltip: Steer only into a turn that is running (`queuedMessageCardSteers`). */
export function queuedMessageCardSendNow(
  card: Pick<QueuedMessageCard, 'hold' | 'command'>,
  agentWorking: boolean,
  t: Translate = translate,
  /** The agent takes a mid-turn message only by cancelling its turn (`steering: 'queue'`). */
  cancelsTurn = false
): {
  /** Steer's ↳, or Send's paper plane. */
  steers: boolean
  /** Steering stops the running turn first: Interrupt & send's stop glyph. */
  interrupts: boolean
  label: string
  hint: string
} {
  // Any card's send into a running turn cancels it there, a paused or returned card's included.
  if (agentWorking && cancelsTurn && !card.command) {
    return {
      steers: true,
      interrupts: true,
      label: t('components.native-chat.queuedMessages.interruptSend', 'Interrupt & send'),
      hint: t(
        'components.native-chat.queuedMessages.interruptSendHint',
        "Stop the agent's current turn, then send this message"
      )
    }
  }
  if (!agentWorking || !queuedMessageCardSteers(card)) {
    return {
      steers: false,
      interrupts: false,
      label: t('components.native-chat.queuedMessages.send', 'Send'),
      hint: t('components.native-chat.queuedMessages.sendHint', 'Send this message now')
    }
  }
  return {
    steers: true,
    interrupts: false,
    label: t('components.native-chat.queuedMessages.steer', 'Steer'),
    hint: t(
      'components.native-chat.queuedMessages.steerHint',
      'Send now, while the agent keeps working'
    )
  }
}
