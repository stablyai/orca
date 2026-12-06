import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-model-catalog-wire'
import { finishedListingIds } from '../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import type { AgentSessionOptionsResult } from '../../shared/agent-session/options/protocol/agent-session-options-result'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export type AgentOptionChoices = Pick<
  AgentSessionOptionsResult,
  'models' | 'modelsKnown' | 'listedModelIds' | 'fastModeSupport'
>

export async function readAgentOptionChoices(
  client: RuntimeClient,
  sessionId: string,
  raw: AgentSessionOptionsResult,
  { closedCodexChat }: { closedCodexChat: boolean }
): Promise<AgentOptionChoices> {
  const { models, modelsKnown, listedModelIds, fastModeSupport } = raw
  const saved: AgentOptionChoices = {
    models,
    ...(modelsKnown !== undefined ? { modelsKnown } : {}),
    ...(listedModelIds !== undefined ? { listedModelIds } : {}),
    ...(fastModeSupport !== undefined ? { fastModeSupport } : {})
  }
  if (!closedCodexChat || modelsKnown !== false) {
    return saved
  }

  // A cold Codex chat has no static inventory. Probe the chat's own account and workspace.
  const catalog = await client
    .call<AgentSessionModelCatalogResult>('agentSession.modelCatalog', {
      agent: 'codex',
      sessionId,
      waitForListing: true
    })
    .then(({ result }) => result)
    .catch((error: unknown) => {
      if (
        error instanceof RuntimeClientError &&
        (error.code === 'method_not_found' || error.code === 'forbidden')
      ) {
        return null
      }
      throw error
    })
  if (!catalog || catalog.origin === 'unknown') {
    return saved
  }
  const listed = finishedListingIds(catalog)
  return listed
    ? {
        models: [
          ...catalog.models,
          ...models.filter(({ id }) => id === raw.current.model && !listed.includes(id))
        ],
        listedModelIds: listed,
        ...(fastModeSupport || catalog.fastModeSupport
          ? { fastModeSupport: fastModeSupport ?? catalog.fastModeSupport }
          : {})
      }
    : saved
}
