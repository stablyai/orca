import { NativeChatActionButton } from '../composer/controls/NativeChatActionButton'
import {
  isNativeChatFailureRowResolved,
  isNativeChatSetupFailureKind,
  nativeChatSetupAction,
  useNativeChatHostSetupView
} from './native-chat-host-setup'
import { useTranslate } from '../../../i18n/use-translate'

type NativeChatSetupButtonProps = {
  failureKind?: string
  /** The failure fact, standing for `failureKind` and `failedCommand` both. */
  fact?: { kind: string; agentCommand?: string }
  /** The transcript row that reports the failure; a later successful turn resolved it. */
  rowId: string | undefined
  /** The failure this button fixes, so an acknowledged Command reset for it is not offered again. */
  failure?: unknown
  /** The custom Command the failure records; a reset leaves a newer one alone. */
  failedCommand?: string
}

export function NativeChatSetupButton({
  fact,
  ...props
}: NativeChatSetupButtonProps): React.JSX.Element | null {
  const failureKind = props.failureKind ?? fact?.kind
  const failedCommand = props.failedCommand ?? fact?.agentCommand
  return isNativeChatSetupFailureKind(failureKind) ? (
    <EligibleNativeChatSetupButton
      {...props}
      failureKind={failureKind}
      failedCommand={failedCommand}
    />
  ) : null
}

function EligibleNativeChatSetupButton({
  failureKind,
  rowId,
  failure,
  failedCommand
}: NativeChatSetupButtonProps): React.JSX.Element | null {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const action = isNativeChatFailureRowResolved(setup, rowId)
    ? undefined
    : nativeChatSetupAction(failureKind, setup, t, failure, failedCommand)
  return action ? (
    <NativeChatActionButton primary disabled={action.disabled} onClick={action.onClick}>
      {action.label}
    </NativeChatActionButton>
  ) : null
}
