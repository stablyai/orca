import {
  modelMenuUnknown,
  usesModelSpecificAcpEfforts
} from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { demandAgentModelEfforts, type InFlightListing } from './agent-model-catalog-lister'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'

type PartialAttempt = { agent: string; at: number; startupFallback?: boolean }

function recordAgentModelCatalogPartialAttempt(
  attempts: Map<string, PartialAttempt>,
  key: string,
  attempt: PartialAttempt,
  cap: number
): void {
  attempts.set(key, attempt)
  while (attempts.size > cap) {
    const oldest = attempts.keys().next().value
    if (oldest !== undefined) {
      attempts.delete(oldest)
    }
  }
}

function agentModelEffortProbeDue(
  entry: AgentModelCatalogEntry | undefined,
  attempts: Map<string, PartialAttempt>,
  model: string | undefined
): boolean {
  if (
    !model ||
    !entry ||
    !usesModelSpecificAcpEfforts(entry.agent) ||
    !entry.models.some((row) => row.id === model && modelMenuUnknown(entry.agent, row))
  ) {
    return false
  }
  // A missing provider during startup says nothing about a later healthy listing.
  const attempt = attempts.get(JSON.stringify([entry.fingerprint, model]))
  return !attempt || (attempt.startupFallback === true && !entry.startupFallback)
}

/** Target demand shares the catalog's flights and bounded partial-attempt lifetime. */
export function createAgentModelEffortDiscovery(input: {
  entries: ReadonlyMap<string, AgentModelCatalogEntry>
  refreshes: ReadonlyMap<string, InFlightListing>
  attempts: Map<string, PartialAttempt>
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
          { agent, at: input.now() },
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
        {
          agent,
          at: input.now(),
          startupFallback: !!input.entries.get(fingerprint)?.startupFallback
        },
        input.cap
      )
  }
}
