import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'
import {
  EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
  expiresAgentModelListing
} from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
export function agentModelListingExpired(entry: AgentModelCatalogEntry, now: number): boolean {
  if (!expiresAgentModelListing(entry.agent) || !entry.discovered) {
    return false
  }
  const age = now - (entry.verifiedAt ?? entry.discovered.at)
  return age < 0 || age >= EXPIRING_AGENT_MODEL_LISTING_TTL_MS
}

export function agentModelCatalogEntryIsStale(
  entry: AgentModelCatalogEntry,
  due: boolean,
  now: number
): boolean {
  return (
    due ||
    !entry.discovered ||
    now >= (entry.seen?.relistAfter ?? Infinity) ||
    agentModelListingExpired(entry, now)
  )
}
