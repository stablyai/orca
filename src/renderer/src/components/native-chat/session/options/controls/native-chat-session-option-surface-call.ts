import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { agentSessionThrownFailure } from '../../../../../../../shared/agent-session/failures/agent-session-write-failure'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { agentSessionWriteFailureText } from '../../../messages/notices/agent-session-write-notice-text'
import { SessionOptionApplyError } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-apply-failure'
import { sessionOptionApplyErrorText } from './native-chat-session-option-apply-error-text'

/** Translate host log errors through the failure table; local errors are already user-facing. */
function optionUpdateFailureDescription(error: unknown): string {
  if (error instanceof RuntimeRpcCallError) {
    return agentSessionWriteFailureText(agentSessionThrownFailure(error, error.code), 'option')
  }
  if (error instanceof SessionOptionApplyError) {
    return sessionOptionApplyErrorText(error)
  }
  return error instanceof Error ? error.message : String(error)
}

export function runSessionOptionSurfaceCall<T>(
  pending: T,
  setPending: (pending: T | null) => void,
  call: () => Promise<unknown>
): Promise<boolean> {
  setPending(pending)
  return call()
    .then((result) =>
      typeof result === 'object' && result !== null && 'accepted' in result
        ? result.accepted !== false
        : true
    )
    .catch((error) => {
      toast.error(
        translate('components.native-chat.composer.optionUpdateFailed', 'Could not update option'),
        { description: optionUpdateFailureDescription(error) }
      )
      return false
    })
    .finally(() => setPending(null))
}
