import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'

export function codexDaybreakModel(
  host: CodexTurnHost,
  choices: Readonly<Record<string, string>>
): string | undefined {
  return choices.model ?? host.appliedTurnOptions?.model ?? host.reportedOptions?.model
}

/** Picker caches guide display. Only the app server about to run this turn can confirm access. */
export async function verifyCodexDaybreakModel(
  host: CodexTurnHost,
  choices: Readonly<Record<string, string>>,
  signal?: AbortSignal
): Promise<string> {
  const model = codexDaybreakModel(host, choices)
  if (model) {
    const deadline = Date.now() + 5000
    const listing = await waitForPromiseWithSignal(
      listCodexModelPages((params) => {
        signal?.throwIfAborted()
        const timeoutMs = deadline - Date.now()
        if (timeoutMs <= 0) {
          throw new Error('Codex model listing timed out')
        }
        return host.connection.request('model/list', params, { timeoutMs })
      }).catch(() => null),
      signal
    )
    if (listing?.models.some((row) => row.id === model && row.supportsDaybreakBlue)) {
      return model
    }
    if (listing?.complete) {
      // A new chat may not have a bound catalog yet. Resolve its scope before refreshing.
      void host.catalogAccess?.demand?.({ relist: true }).catch(() => undefined)
    }
  }
  return rejectUnverifiedDaybreak()
}

export function rejectUnverifiedDaybreak(): never {
  throw new StructuredAgentSessionInputNotAdmitted({
    state: 'rejected',
    ...codexDispatchRejection(
      agentSessionFailureFact('providerRejected', {
        detail: providerDiagnostic(
          'Could not verify Daybreak Blue for this model and account. Check the model picker or turn off Daybreak and try again.',
          'person'
        ),
        neverReachedAgent: true
      })
    )
  })
}
