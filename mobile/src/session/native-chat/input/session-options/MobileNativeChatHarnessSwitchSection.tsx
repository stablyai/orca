import type { ReactElement } from 'react'
import {
  isReadOnlySessionOptionValue,
  sessionOptionDispatchUnconfirmed,
  type SessionOptionDescriptor,
  type SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  nativeChatModelPillLabel,
  nativeChatSessionOptionLabel
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { mobileNativeChatSessionOptionSay } from './native-chat-session-option-copy'
import { mobileSessionOptionSummaryValue } from './mobile-native-chat-session-option-labels'
import {
  descriptorRowElements,
  SessionOptionSummaryRow,
  showsSessionOptionAsSwitch
} from './MobileNativeChatSessionOptionRows'

/** A home row: a switch in place, or the current value with a chevron to its own list. */
export function sessionOptionHomeRow(
  descriptor: SessionOptionDescriptor,
  locked: (descriptor: SessionOptionDescriptor) => boolean,
  onSetOption: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void,
  onNavigate: (page: string) => void,
  t: Translate
): ReactElement[] {
  const say = mobileNativeChatSessionOptionSay(t)
  const disabled = locked(descriptor) || !descriptor.settable
  if (showsSessionOptionAsSwitch(descriptor)) {
    return descriptorRowElements(
      {
        descriptor,
        disabled,
        onSetOption: (value) => onSetOption(descriptor, value),
        onInvokeAction: () => onNavigate(descriptor.id)
      },
      t
    )
  }
  return [
    <SessionOptionSummaryRow
      key={descriptor.id}
      label={nativeChatSessionOptionLabel(descriptor, say)}
      value={
        descriptor.category === 'model'
          ? nativeChatModelPillLabel(descriptor, say)
          : mobileSessionOptionSummaryValue(descriptor, t)
      }
      subtitle={
        sessionOptionDispatchUnconfirmed(descriptor)
          ? t('chat.sessionOptionPickers.dispatchUnconfirmed', 'Sent to the agent — not confirmed')
          : undefined
      }
      disabled={disabled}
      onPress={
        isReadOnlySessionOptionValue(descriptor) ? undefined : () => onNavigate(descriptor.id)
      }
    />
  ]
}
