import { NativeChatActionButton } from '../composer/controls/NativeChatActionButton'
import {
  isNativeChatFailureRowResolved,
  isNativeChatSetupFailureKind,
  nativeChatSetupAction,
  useNativeChatHostSetupView
} from './native-chat-host-setup'
import { useTranslate } from '../../../i18n/use-translate'

type NativeChatSetupButtonProps = {
  failureKind: string | undefined
  /** The transcript row that reports the failure; a later successful turn resolved it. */
  rowId: string | undefined
  /** The failure this button fixes, so an acknowledged Command reset for it is not offered again. */
  failure?: unknown
}

export function NativeChatSetupButton(props: NativeChatSetupButtonProps): React.JSX.Element | null {
  return isNativeChatSetupFailureKind(props.failureKind) ? (
    <EligibleNativeChatSetupButton {...props} />
  ) : null
}

function EligibleNativeChatSetupButton({
  failureKind,
  rowId,
  failure
}: NativeChatSetupButtonProps): React.JSX.Element | null {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const action = isNativeChatFailureRowResolved(setup, rowId)
    ? undefined
    : nativeChatSetupAction(failureKind, setup, t, failure)
  return action ? (
    <NativeChatActionButton primary disabled={action.disabled} onClick={action.onClick}>
      {action.label}
    </NativeChatActionButton>
  ) : null
}
