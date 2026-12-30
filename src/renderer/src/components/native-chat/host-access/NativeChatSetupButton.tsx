import { Button } from '@/components/ui/button'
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
  rowId,
  compact = false
}: {
  failureKind: string | undefined
  /** The transcript row that reports the failure; a later successful turn resolved it. */
  rowId: string | undefined
  /** Sized to sit beside a notice's words. */
  compact?: boolean
}): React.JSX.Element | null {
  return isNativeChatSetupFailureKind(failureKind) ? (
    <EligibleNativeChatSetupButton failureKind={failureKind} rowId={rowId} compact={compact} />
  ) : null
}

function EligibleNativeChatSetupButton({
  failureKind,
  rowId,
  compact
}: {
  failureKind: string | undefined
  rowId: string | undefined
  compact: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const action = isNativeChatFailureRowResolved(setup, rowId)
    ? undefined
    : nativeChatSetupAction(failureKind, setup, t)
  if (action && compact) {
    return (
      <Button type="button" size="toolbar" disabled={action.disabled} onClick={action.onClick}>
        {action.label}
      </Button>
    )
  }
  return action ? (
    <NativeChatActionButton primary disabled={action.disabled} onClick={action.onClick}>
      {action.label}
    </NativeChatActionButton>
  ) : null
}
