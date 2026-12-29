import { configuredDefaultFacts } from './agent-model-catalog-configured-row'
import type { AgentModelCatalogEntry, AgentModelCatalogListing } from './agent-model-catalog-entry'

/** Display observations share listing lifetime but are never durable facts. */
export function serializedAgentModelCatalogListing(
  listing: AgentModelCatalogListing | null
): AgentModelCatalogListing | null {
  return (
    listing && {
      ...listing,
      models: listing.models.map(({ declaredDefaultEffort: _declaration, ...model }) => model)
    }
  )
}

/** Exclude clocks so unchanged catalog facts do not trigger disk writes. */
export function agentModelCatalogListingKey(entry: AgentModelCatalogEntry): string {
  const facts = (listing: AgentModelCatalogListing | null): unknown =>
    listing && [
      listing.origin,
      serializedAgentModelCatalogListing(listing)?.models,
      listing.fastModeSupport ?? null,
      listing.complete ?? null,
      listing.listsEveryModel ?? null
    ]
  return JSON.stringify([
    facts(entry.discovered),
    facts(entry.live),
    configuredDefaultFacts(entry.configured),
    entry.configured?.fromDiscovery
  ])
}
