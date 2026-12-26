import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { agentSessionThrownFailure } from '../../../../../../../shared/agent-session/failures/agent-session-write-failure'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { agentSessionWriteFailureText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { SessionOptionApplyError } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-apply-failure'
import { errorMessage } from '../../../../../../../shared/errors/error-message'
import { sessionOptionApplyErrorText } from './native-chat-session-option-apply-error-text'

/** Translate host log errors through the failure table; local errors are already user-facing. */
function optionUpdateFailureDescription(error: unknown): string {
  if (error instanceof RuntimeRpcCallError) {
    return agentSessionWriteFailureText(agentSessionThrownFailure(error, error.code), 'option')
  }
  if (error instanceof SessionOptionApplyError) {
    return sessionOptionApplyErrorText(error)
  }
  return errorMessage(error)
}

export function toastSessionOptionUpdateFailure(error: unknown): void {
  toast.error(
    translate('components.native-chat.composer.optionUpdateFailed', 'Could not update option'),
    { description: optionUpdateFailureDescription(error) }
  )
}

export function runSessionOptionSurfaceCall<T>(
  pending: T,
  setPending: (pending: T | null) => void,
  call: () => Promise<unknown>
): void {
  setPending(pending)
  void call()
    .catch(toastSessionOptionUpdateFailure)
    .finally(() => setPending(null))
}
