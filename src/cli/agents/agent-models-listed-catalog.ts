import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import { readAgentSessionUnavailable } from '../../shared/agent-session/failures/agent-session-availability'
import { finishedListingIds } from '../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { RuntimeClientError } from '../runtime/connection/types'

/** A finished listing for the agent, or the reason none can be shown. */
export function listedCatalog(agent: string, catalog: AgentSessionModelCatalogResult) {
  if (
    catalog.origin !== 'unknown' &&
    !catalog.waitExpired &&
    finishedListingIds(catalog)?.every((id) => id.trim())
  ) {
    return { agent, ...catalog }
  }
  const reason = readAgentSessionUnavailable(catalog.unavailable)?.reason
  const reasons = {
    cliMissing: 'The agent CLI is missing.',
    agentCommandNotRunnable: 'The configured agent command cannot run.',
    notSignedIn: 'The provider account is signed out.'
  }
  const message = catalog.waitExpired
    ? 'Timed out waiting for the provider to finish listing models. Try again.'
    : reason
      ? reasons[reason]
      : catalog.listingInProgress
        ? 'The model listing is still in progress. Try again.'
        : 'The provider did not return a model listing for this host and workspace.'
  throw new RuntimeClientError(
    catalog.waitExpired ? 'model_catalog_timeout' : 'model_catalog_unavailable',
    `${agent}: ${message}`,
    {
      agent,
      ...catalog
    }
  )
}
