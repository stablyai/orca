import { NativeChatActionButton } from '../composer/controls/NativeChatActionButton'
import {
  isNativeChatFailureRowResolved,
  isNativeChatSetupFailureKind,
  nativeChatSetupAction,
  useNativeChatHostSetupView
} from './native-chat-host-setup'
import { useTranslate } from '../../../i18n/use-translate'

export function NativeChatSetupButton({
  failureKind,
  rowId,
  label
}: {
  failureKind: string | undefined
  /** The transcript row that reports the failure; a later successful turn resolved it. */
  rowId: string | undefined
  /** Words for the button in place of the default (e.g. "Open terminal to sign in"). */
  label?: string
}): React.JSX.Element | null {
  return isNativeChatSetupFailureKind(failureKind) ? (
    <EligibleNativeChatSetupButton failureKind={failureKind} rowId={rowId} label={label} />
  ) : null
}

function EligibleNativeChatSetupButton({
  failureKind,
  rowId,
  label
}: {
  failureKind: string | undefined
  rowId: string | undefined
  label?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const action = isNativeChatFailureRowResolved(setup, rowId)
    ? undefined
    : nativeChatSetupAction(failureKind, setup, t)
  return action ? (
    <NativeChatActionButton primary disabled={action.disabled} onClick={action.onClick}>
      {label && !action.disabled ? label : action.label}
    </NativeChatActionButton>
  ) : null
}
