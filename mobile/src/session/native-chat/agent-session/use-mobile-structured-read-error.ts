import { isFinalAgentSessionReadRefusal } from '#shared/agent-session/failures/structured-agent-session-read-refusal'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import { agentSessionReadRefusalText } from './mobile-structured-agent-session-rpc'

/** A failed transcript read as the chat shows it: worded here, where the chat's computer can be
 *  named (state.error is the read's own text), and whether it failed for good. */
export function useMobileStructuredReadError(
  state: Pick<StructuredAgentSessionState, 'status' | 'error' | 'readRefusal'>,
  retry: () => void
): { error: string | undefined; readFailedFinally: boolean; retryRead: (() => void) | undefined } {
  const hostUpdate = useHostUpdateToast().message
  const failed = state.status === 'error'
  const readFailedFinally = failed && isFinalAgentSessionReadRefusal(state.readRefusal)
  return {
    error: state.readRefusal
      ? agentSessionReadRefusalText(state.readRefusal, hostUpdate)
      : state.error,
    readFailedFinally,
    retryRead: failed && !readFailedFinally ? retry : undefined
  }
}
