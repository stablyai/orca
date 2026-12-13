import { triggerError } from '../../../platform/haptics/haptics'
import { toastContent, type ToastContent } from '../../../components/feedback/toast-content'
import { terminalCreateCopy } from './mobile-session-terminal-create-copy'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../../../../src/shared/agent-accounts/antigravity/antigravity-launch-messages'
import { translate } from '../../../i18n/mobile-i18n'
import type { MobileSessionAttachmentsModel } from '../../../files/attachments/use-mobile-session-attachments'
import type { MobileSessionTerminalCreateOptions } from './mobile-session-terminal-create-request'

export function createMobileSessionTerminalCreateFeedback(args: {
  sourceFork: MobileSessionTerminalCreateOptions['sourceChatFork']
  isCurrent: () => boolean
  setCreateError: MobileSessionAttachmentsModel['setCreateError']
  showToast: MobileSessionAttachmentsModel['showToast']
  options: MobileSessionTerminalCreateOptions | undefined
}) {
  const { sourceFork, isCurrent, setCreateError, showToast, options } = args

  // Words alone, or the shared toast with its action (a computer too old to fork: its Update).
  const reportFork = (toast: string | ToastContent): void => {
    if (!sourceFork || !isCurrent()) {
      return
    }
    setCreateError(toastContent(toast).message)
    triggerError()
    showToast(toast, 3000)
  }

  // Surface host-specific create errors so users can distinguish exhausted PTYs, disabled agents and missing ownership.
  function reportCreateFailure(hostReason: string): void {
    if (!isCurrent()) {
      return
    }
    const detail = hostReason.trim()
    const reason =
      detail === ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
        ? translate(
            'chat.notice.antigravityNativeAccountChanged',
            ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
          )
        : detail || options?.errorToast || terminalCreateCopy.createFailed()
    setCreateError(reason)
    // Only empty sessions show inline errors; existing tabs need toast feedback.
    triggerError()
    showToast(reason, 1800)
  }

  return { reportFork, reportCreateFailure }
}
