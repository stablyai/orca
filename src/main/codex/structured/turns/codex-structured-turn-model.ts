import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { codexThreadModel } from '../launch/codex-thread-model-selection'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'

/** The model a turn sends to its thread; a selection for another provider never reaches Codex. */
export function codexTurnModel(host: CodexTurnHost, id: string | undefined): string | undefined {
  if (id === undefined) {
    return undefined
  }
  try {
    return codexThreadModel(id, host.selectedModelProvider)
  } catch (error) {
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...codexDispatchRejection(
        agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(
            error instanceof Error ? error.message : 'Invalid configured Codex model selection',
            'log'
          ),
          neverReachedAgent: true
        })
      )
    })
  }
}
