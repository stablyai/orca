import { isFinalAgentSessionReadRefusal } from '../../../../../src/shared/agent-session/failures/structured-agent-session-read-refusal'
import type { StructuredAgentSessionState } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import { agentSessionReadRefusalText } from './mobile-structured-agent-session-rpc'

/** A failed transcript read as the chat shows it: worded here, where the chat's computer can be
 *  named (state.error is the read's own text), and whether it failed for good. */
export function useMobileStructuredReadError(
  state: Pick<StructuredAgentSessionState, 'status' | 'error' | 'readRefusal'>
): { error: string | undefined; readFailedFinally: boolean } {
  const hostUpdate = useHostUpdateToast().message
  return {
    error: state.readRefusal
      ? agentSessionReadRefusalText(state.readRefusal, hostUpdate)
      : state.error,
    readFailedFinally: state.status === 'error' && isFinalAgentSessionReadRefusal(state.readRefusal)
  }
}
