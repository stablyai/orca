import { NativeChatActionButton } from '../composer/controls/NativeChatActionButton'
import {
  isNativeChatFailureRowResolved,
  isNativeChatSetupFailureKind,
  useNativeChatHostSetupView
} from './native-chat-host-setup'
import { nativeChatSetupAction } from './native-chat-sign-in-notice'
import { useTranslate } from '../../../i18n/use-translate'

export function NativeChatSetupButton({
  failureKind,
  rowId
}: {
  failureKind: string | undefined
  /** The transcript row that reports the failure; a later successful turn resolved it. */
  rowId: string | undefined
}): React.JSX.Element | null {
  return isNativeChatSetupFailureKind(failureKind) ? (
    <EligibleNativeChatSetupButton failureKind={failureKind} rowId={rowId} />
  ) : null
}

function EligibleNativeChatSetupButton({
  failureKind,
  rowId
}: {
  failureKind: string | undefined
  rowId: string | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const action = isNativeChatFailureRowResolved(setup, rowId)
    ? undefined
    : nativeChatSetupAction(failureKind, setup, t)
  return action ? (
    <NativeChatActionButton primary disabled={action.disabled} onClick={action.onClick}>
      {action.busyLabel ? (
        <span className="grid place-items-center">
          <span
            aria-hidden={action.disabled}
            className="col-start-1 row-start-1 aria-hidden:opacity-0 aria-hidden:delay-200 transition-opacity duration-0"
          >
            {action.label}
          </span>
          <span
            aria-hidden={!action.disabled}
            className="col-start-1 row-start-1 aria-hidden:opacity-0 aria-hidden:delay-0 transition-opacity delay-200 duration-0"
          >
            {action.busyLabel}
          </span>
        </span>
      ) : (
        action.label
      )}
    </NativeChatActionButton>
  ) : null
}
