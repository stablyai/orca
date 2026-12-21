import type { CodexTurnHost } from './codex-structured-turn-contract'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { isBoundProviderChildExitedError } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-acquire-aborts'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'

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
    const fact = isBoundProviderChildExitedError(signal.reason)
      ? (signal.reason.failure ?? agentSessionFailureFact('providerExited'))
      : agentSessionFailureFact('cancelled')
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...codexDispatchRejection({ ...fact, neverReachedAgent: true })
    })
  }
}

export function refuseRefill(host: CodexTurnHost, id: string): never {
  host.dispatchEchoes.disarm(id)
  throw new StructuredAgentSessionInputNotAdmitted({
    state: 'rejected',
    ...codexDispatchRejection(agentSessionFailureFact('notDelivered', { neverReachedAgent: true }))
  })
}
export function restoreCodexOptions(
  host: CodexTurnHost,
  saved: Map<string, string> | null | undefined
): void {
  if (saved) {
    host.options.clear()
    for (const [key, value] of saved) {
      host.options.set(key, value)
    }
  }
}
