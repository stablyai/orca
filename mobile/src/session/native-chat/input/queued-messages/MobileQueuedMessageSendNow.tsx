import { CircleStop, CornerDownRight, Send } from 'lucide-react-native'
import type { queuedMessageCardSendNowAction } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import type { Translate } from '../../../../i18n/mobile-i18n'

type MobileQueuedSendNowAction = ReturnType<typeof queuedMessageCardSendNowAction>

/** Steer's, Interrupt's or Send's label and spoken hint (`queuedMessageCardSendNowAction`). */
export function mobileQueuedSendNowCopy(
  action: MobileQueuedSendNowAction,
  t: Translate
): { label: string; hint: string } {
  switch (action) {
    case 'steer':
      return {
        label: t('session.queuedMessageCardRow.steer', 'Steer'),
        hint: t('session.queuedMessageCardRow.steerHint', 'Submit without interrupting the model')
      }
    case 'interrupt':
      return {
        label: t('session.queuedMessageCardRow.interrupt', 'Interrupt & send'),
        hint: t(
          'session.queuedMessageCardRow.interruptHint',
          "Stop the agent's current turn and send this message now"
        )
      }
    case 'send':
      return {
        label: t('session.queuedMessageCardRow.send', 'Send'),
        hint: t('session.queuedMessageCardRow.sendHint', 'Send this message')
      }
  }
}

/** The send-now glyph for `mobileQueuedSendNowCopy`'s action. */
export function MobileQueuedSendNowIcon({
  action,
  color
}: {
  action: MobileQueuedSendNowAction
  color: string
}): React.JSX.Element {
  const Icon = action === 'steer' ? CornerDownRight : action === 'interrupt' ? CircleStop : Send
  return <Icon size={12} color={color} strokeWidth={2} />
}
