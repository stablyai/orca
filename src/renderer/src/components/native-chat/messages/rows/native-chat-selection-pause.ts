// A send paused after the agent's sign-in changed: its one way out opens this chat's model or effort
// picker. The message then waits for Send, as a sign-in's does.
import { translate } from '@/i18n/i18n'
import type { NativeChatSignInButton } from '../../host-access/native-chat-sign-in-notice'
import type { SessionOptionDescriptor } from '../../../../../../shared/native-chat/input/native-chat-session-options'

export type NativeChatSelectionPick = 'model' | 'effort'

/** The paused line's button, in the Sign in button's shape. */
export function nativeChatSelectionPauseButton(
  pick: NativeChatSelectionPick,
  open: (optionId: NativeChatSelectionPick) => void,
  t = translate
): NativeChatSignInButton {
  return pick === 'effort'
    ? {
        label: t('components.native-chat.selectionPause.changeEffort', 'Change effort'),
        description: t(
          'components.native-chat.selectionPause.changeEffortDescription',
          "Opens this chat's effort picker"
        ),
        busy: false,
        onClick: () => open('effort')
      }
    : {
        label: t('components.native-chat.selectionPause.changeModel', 'Change model'),
        description: t(
          'components.native-chat.selectionPause.changeModelDescription',
          "Opens this chat's model picker"
        ),
        busy: false,
        onClick: () => open('model')
      }
}

/** Whether the chat's picker opens for a pause's button, by the picker's own rule: a model to show,
 *  and an option it may set now. When not, the line says the way out in words instead. */
export function nativeChatSelectionPickerOpens(
  snapshot: readonly Pick<SessionOptionDescriptor, 'category' | 'settable' | 'transport'>[],
  isWorking: boolean
): boolean {
  return (
    snapshot.some((descriptor) => descriptor.category === 'model') &&
    snapshot.some(
      (descriptor) =>
        descriptor.settable && (!isWorking || descriptor.transport === 'agent-session')
    )
  )
}
