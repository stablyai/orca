import type { CodexTurnHost } from './codex-structured-turn-contract'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'

export type CodexTurnDispatchHost = CodexTurnHost & Pick<CodexSession, 'retryBudget'>

export function checkDispatchAuthority(
  host: CodexTurnDispatchHost,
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
  // Keep input out of the failed turn while its best-effort interrupt is in flight.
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
