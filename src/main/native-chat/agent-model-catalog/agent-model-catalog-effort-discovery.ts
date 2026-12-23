import { usesModelSpecificAcpEfforts } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { demandAgentModelEfforts, type InFlightListing } from './agent-model-catalog-lister'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'

function recordAgentModelCatalogPartialAttempt(
  attempts: Map<string, { agent: string; at: number }>,
  key: string,
  agent: string,
  now: number,
  cap: number
): void {
  attempts.set(key, { agent, at: now })
  while (attempts.size > cap) {
    const oldest = attempts.keys().next().value
    if (oldest !== undefined) {
      attempts.delete(oldest)
    }
  }
}

function agentModelEffortProbeDue(
  entry: AgentModelCatalogEntry | undefined,
  attempts: Map<string, { agent: string; at: number }>,
  model: string | undefined
): boolean {
  // Droid learns menus only from real chats because it cannot delete probe sessions.
  if (!model || !entry || entry.agent === 'droid' || !usesModelSpecificAcpEfforts(entry.agent)) {
    return false
  }
  return (
    entry.models.some((row) => row.id === model && row.effortsKnown === false) &&
    !attempts.has(JSON.stringify([entry.fingerprint, model]))
  )
}

/** Target demand shares the catalog's flights and bounded partial-attempt lifetime. */
export function createAgentModelEffortDiscovery(input: {
  entries: ReadonlyMap<string, AgentModelCatalogEntry>
  refreshes: ReadonlyMap<string, InFlightListing>
  attempts: Map<string, { agent: string; at: number }>
  failed: (fingerprint: string) => boolean
  now: () => number
  cap: number
}) {
  return {
    catalogAttempted(fingerprint: string, agent: string, complete: boolean): void {
      input.attempts.delete(fingerprint)
      if (!complete) {
        recordAgentModelCatalogPartialAttempt(
          input.attempts,
          fingerprint,
          agent,
          input.now(),
          input.cap
        )
      }
    },
    due: (fingerprint: string, model: string | undefined): boolean =>
      !input.failed(fingerprint) &&
      agentModelEffortProbeDue(input.entries.get(fingerprint), input.attempts, model),
    demand: (fingerprint: string, model: string | undefined): void =>
      demandAgentModelEfforts(input.refreshes.get(fingerprint), model, input.cap),
    attempted: (fingerprint: string, agent: string, model: string): void =>
      recordAgentModelCatalogPartialAttempt(
        input.attempts,
        JSON.stringify([fingerprint, model]),
        agent,
        input.now(),
        input.cap
      )
  }
}
