import type { CodexTurnHost } from './codex-structured-turn-contract'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'

export function checkDispatchAuthority(
  host: CodexTurnHost,
  id: string,
  signal?: AbortSignal,
  isCurrent?: () => boolean
): void {
  if (isCurrent?.() === false) {
    host.dispatchEchoes.disarm(id)
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...codexDispatchRejection(
        agentSessionFailureFact('providerExited', { neverReachedAgent: true })
      )
    })
  }
  // Checked before each request goes out: an abort here proves Codex never got the message.
  if (signal?.aborted) {
    host.dispatchEchoes.disarm(id)
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...codexDispatchRejection(agentSessionFailureFact('cancelled', { neverReachedAgent: true }))
    })
  }
  // turn/start can steer into the failed turn until Codex acknowledges its interrupt.
  if (host.retryBudget?.interrupting) {
    host.dispatchEchoes.disarm(id)
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...codexDispatchRejection(
        agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic('The previous turn is still stopping.', 'person'),
          neverReachedAgent: true
        })
      )
    })
  }
}
