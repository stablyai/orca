import { CircleStop, CornerDownRight, Send } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  queuedMessageCardSendNowAction,
  type QueuedMessageSendNowAction
} from '../../../../../shared/agent-session/view/queued-message-send-now-action'

/** Steer's, Interrupt's or Send's label and tooltip (`queuedMessageCardSendNowAction`). */
export function queuedMessageCardSendNow(
  card: Parameters<typeof queuedMessageCardSendNowAction>[0],
  agentWorking: boolean,
  steerInterrupts: boolean,
  t: Translate = translate
): {
  /** Picks the glyph: Steer's ↳, Interrupt's stop, or Send's paper plane. */
  action: QueuedMessageSendNowAction
  label: string
  hint: string
} {
  const action = queuedMessageCardSendNowAction(card, agentWorking, steerInterrupts)
  if (action === 'next') {
    return {
      action,
      label: t('components.native-chat.queuedMessages.runNext', 'Run next'),
      hint: t(
        'components.native-chat.queuedMessages.runNextHint',
        'Runs right after the current turn.'
      )
    }
  }
  if (action === 'send') {
    return {
      action,
      label: t('components.native-chat.queuedMessages.send', 'Send'),
      hint: t('components.native-chat.queuedMessages.sendHint', 'Send this message now')
    }
  }
  if (action === 'interrupt') {
    return {
      action,
      label: t('components.native-chat.queuedMessages.interrupt', 'Interrupt & send'),
      hint: t(
        'components.native-chat.queuedMessages.interruptHint',
        "Stop the agent's current turn and send this message now"
      )
    }
  }
  return {
    action,
    label: t('components.native-chat.queuedMessages.steer', 'Steer'),
    hint: t(
      'components.native-chat.queuedMessages.steerHint',
      'Send now, while the agent keeps working'
    )
  }
}

/** The send-now glyph for `queuedMessageCardSendNow`'s action. */
export function QueuedMessageSendNowIcon({
  action,
  className
}: {
  action: QueuedMessageSendNowAction
  className: string
}): React.JSX.Element {
  return action === 'steer' ? (
    <CornerDownRight className={className} />
  ) : action === 'interrupt' ? (
    <CircleStop className={className} />
  ) : (
    <Send className={className} />
  )
}
