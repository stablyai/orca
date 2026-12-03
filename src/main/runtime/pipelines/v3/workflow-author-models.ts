import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { finishedListingIds } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import type {
  WorkflowAuthorConnection,
  WorkflowAuthorModel
} from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import type { isolatedGenerationConnection } from '../../../text-generation/isolated-generation-connection'
import type { OrcaRuntimeService } from '../../orca-runtime'

export type WorkflowAuthorConnectionBinding = Extract<
  Awaited<ReturnType<typeof isolatedGenerationConnection>>,
  { available: true }
>

export async function readWorkflowAuthorModels(
  runtime: OrcaRuntimeService,
  agent: string,
  connection: WorkflowAuthorConnectionBinding,
  request: { selectedModel?: string; refresh?: true; waitForListing: boolean }
) {
  const catalog = await runtime.structuredAgentModelCatalog()
  return catalog?.read({
    agent,
    selectedModel: request.selectedModel,
    expectedAccountFingerprint: connection.catalogFingerprint,
    waitForListing: request.waitForListing,
    relist: request.refresh,
    // Partial menus and display fallbacks cannot authorize draft generation.
    progress: false,
    verifiedOnly: true
  })
}

export function workflowAuthorModel(
  row: AgentSessionModelOption,
  connection: WorkflowAuthorConnectionBinding
): WorkflowAuthorModel | undefined {
  const { id, label, description, resolvedModel } = row
  if (['default', 'auto'].includes(id) || ['default', 'auto'].includes(resolvedModel ?? id)) {
    return undefined
  }
  return { id, label, description, resolvedModel, effort: modelEffort(row, connection.effort) }
}

function modelEffort(
  row: AgentSessionModelOption,
  transport: WorkflowAuthorConnectionBinding['effort']
): WorkflowAuthorModel['effort'] {
  if (transport === 'unsupported') {
    return { reason: 'transport' }
  }
  if (transport === 'variant' && (row.resolvedModel ?? row.id).includes('#')) {
    return { reason: 'variant' }
  }
  if (row.effortsKnown === false) {
    return { reason: 'unconfirmed' }
  }
  const choices = row.efforts.filter(
    ({ value }) =>
      value.length <= 128 &&
      (transport === 'variant'
        ? value.trim() && value !== 'default' && !value.includes('#')
        : /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value))
  )
  return choices.length ? { choices } : { reason: 'noEfforts' }
}

export function workflowAuthorCatalog(
  listing: Awaited<ReturnType<typeof readWorkflowAuthorModels>>,
  connection: WorkflowAuthorConnectionBinding
): NonNullable<Extract<WorkflowAuthorConnection, { available: true }>['catalog']> {
  return {
    models:
      listing && listing.origin !== 'unknown' && finishedListingIds(listing)
        ? listing.models.flatMap((row) => workflowAuthorModel(row, connection) ?? [])
        : [],
    unavailable: listing?.unavailable,
    listingInProgress: listing?.listingInProgress
  }
}
