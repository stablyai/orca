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
  /** The failure fact, standing for `failureKind` and its Command fingerprint both. */
  fact?: { kind: string; commandFingerprint?: string }
  /** The host's fingerprint of the Command that failed, so its reset leaves a newer one alone. */
  fingerprint?: string
  /** The transcript row that reports the failure; a later successful turn resolved it. */
  rowId: string | undefined
  /** The failure this button fixes, so an acknowledged Command reset for it is not offered again;
   *  the transcript row when unset. */
  failure?: unknown
}

export function NativeChatSetupButton({
  fact,
  ...props
}: NativeChatSetupButtonProps): React.JSX.Element | null {
  const failureKind = props.failureKind ?? fact?.kind
  return isNativeChatSetupFailureKind(failureKind) ? (
    <EligibleNativeChatSetupButton
      {...props}
      failureKind={failureKind}
      fingerprint={props.fingerprint ?? fact?.commandFingerprint}
      // A transcript row is its own failure: its acknowledged reset is not offered again.
      failure={props.failure ?? props.rowId}
    />
  ) : null
}

function EligibleNativeChatSetupButton({
  failureKind,
  fingerprint,
  rowId,
  failure
}: Omit<NativeChatSetupButtonProps, 'fact'>): React.JSX.Element | null {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const action = isNativeChatFailureRowResolved(setup, rowId)
    ? undefined
    : nativeChatSetupAction(failureKind, setup, t, failure, fingerprint)
  return action ? (
    <NativeChatActionButton primary disabled={action.disabled} onClick={action.onClick}>
      {action.label}
    </NativeChatActionButton>
  ) : null
}
