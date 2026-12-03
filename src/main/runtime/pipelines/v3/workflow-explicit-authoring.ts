import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { finishedListingIds } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { listedModelDescribing } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import {
  WorkflowAuthoringError,
  type WorkflowAuthoringResult,
  type WorkflowAuthorConnection,
  type WorkflowAuthorSelection
} from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import { isolatedGenerationConnection } from '../../../text-generation/isolated-generation-connection'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { resolvePipelineV2Launch } from '../v2/pipeline-v2-launch'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import { workflowAuthoringCatalog, type WorkflowAuthoringHost } from './workflow-authoring-catalog'
import { workflowAuthoringPrompt } from './workflow-generation-prompt'
import { projectWorkflowAuthoringReply } from './workflow-authoring-projection'
import { projectWorkflowRefinementReply, workflowRefinementPrompt } from './workflow-refinement'
import type {
  WorkflowRefinementInput,
  WorkflowRefinementResult
} from '../../../../shared/pipelines/v3/workflow-refinement-contract'
import {
  readWorkflowAuthorModels,
  workflowAuthorCatalog,
  workflowAuthorModel
} from './workflow-author-models'

export async function discoverWorkflowAuthor(
  runtime: OrcaRuntimeService,
  agent: string,
  models?: { selectedModel?: string; refresh?: true }
): Promise<WorkflowAuthorConnection> {
  const connection = await isolatedGenerationConnection(runtime, agent)
  if (!connection.available) {
    return { agent, ...connection }
  }
  if (!models) {
    return { agent, available: true, connectionId: connection.id }
  }
  const listing = await readWorkflowAuthorModels(runtime, agent, connection, {
    ...models,
    waitForListing: true
  })
  const current = await isolatedGenerationConnection(runtime, agent)
  if (!current.available || current.id !== connection.id) {
    return {
      agent,
      available: false,
      reason: 'connection_changed',
      message: 'The selected Orca connection changed. Reload its models.'
    }
  }
  return {
    agent,
    available: true,
    connectionId: connection.id,
    catalog: workflowAuthorCatalog(listing, current)
  }
}

function fail(code: string, message: string): never {
  throw new WorkflowAuthoringError({ code, message })
}

export async function authorWorkflowDraft(
  runtime: OrcaRuntimeService,
  input: {
    projectId: string
    draftId: string
    releaseId: string
    description: string
    author: WorkflowAuthorSelection
    refinement?: WorkflowRefinementInput
  },
  host: WorkflowAuthoringHost,
  signal?: AbortSignal
) {
  const { projectId, author } = input
  const wait = <T>(work: Promise<T>) => (signal ? waitForPromiseWithSignal(work, signal) : work)
  const requireConnection = async () => {
    const connection = await wait(isolatedGenerationConnection(runtime, author.agent))
    if (!connection.available) {
      fail(connection.reason, connection.message)
    }
    if (connection.id !== author.connectionId) {
      fail(
        'connection_changed',
        'The selected Orca connection changed. Reselect the connection and model.'
      )
    }
    return connection
  }
  signal?.throwIfAborted()
  const selected = await requireConnection()
  const listing = await wait(
    readWorkflowAuthorModels(runtime, author.agent, selected, {
      selectedModel: author.model,
      waitForListing:
        selected.waitForListing || (selected.effort === 'variant' && author.effort !== undefined)
    })
  )
  const ids = listing && finishedListingIds(listing)
  const row =
    ids && listing.origin !== 'unknown' && listedModelDescribing(listing.models, ids, author.model)
  const choice = row ? workflowAuthorModel(row, selected) : undefined
  if (!choice || ['default', 'auto'].includes(author.model)) {
    fail(
      'model_unavailable',
      `Model ${author.model} is unavailable on the selected Orca connection.`
    )
  }
  const model = choice.resolvedModel ?? choice.id
  if (
    author.effort !== undefined &&
    (!('choices' in choice.effort) ||
      !choice.effort.choices.some(({ value }) => value === author.effort))
  ) {
    fail(
      'effort_unavailable',
      `Reasoning effort ${author.effort} is unavailable for model ${model} on the selected Orca connection.`
    )
  }
  const executor = await wait(
    workflowAuthorChatExecutor(
      runtime,
      projectId,
      listing,
      author.agent,
      model,
      selected.waitForListing
    )
  )
  const operationConfig = host.readOperationConfig?.()
  const snapshot = await wait(
    workflowAuthoringCatalog(projectId, executor, {
      ...host,
      readOperationConfig: () => operationConfig
    })
  )
  const refinement = input.refinement && workflowRefinementPrompt(input, input.refinement)
  const prompt = refinement?.prompt ?? workflowAuthoringPrompt(input.description, snapshot)
  const generate = async (instruction: string) => {
    const connection = await requireConnection()
    let output: string
    try {
      const result = await connection.generate(
        { model, effort: author.effort },
        instruction,
        signal
      )
      signal?.throwIfAborted()
      if (!result.success) {
        if ('errorCode' in result && result.errorCode === 'timedOut') {
          fail(
            'generation_timed_out',
            `${result.error} Try a lower reasoning effort or a shorter description.`
          )
        }
        fail(
          'generation_failed',
          `The selected ${author.agent} connection could not generate with model ${model}. Check that the connection supports isolated text for this model.`
        )
      }
      output = result.rawOutput
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof WorkflowAuthoringError) {
        throw error
      }
      fail(
        'generation_failed',
        `Generation failed on the selected ${author.agent} connection for model ${model}.`
      )
    }
    const current = await wait(workflowAuthoringCatalog(projectId, executor, host))
    if (encodePipelineJson(current) !== encodePipelineJson(snapshot)) {
      fail(
        'catalog_changed',
        'The project action catalog changed during generation. Generate the draft again.'
      )
    }
    await requireConnection()
    signal?.throwIfAborted()
    return output
  }
  const selectedAuthor = { ...author, model }
  if (refinement) {
    const reply = projectWorkflowRefinementReply(await generate(prompt), refinement)
    return {
      contractVersion: 3,
      status: 'refinement',
      author: selectedAuthor,
      ...reply
    } satisfies WorkflowRefinementResult
  }
  const projectReply = async (instruction: string) =>
    wait(
      projectWorkflowAuthoringReply(
        await generate(instruction),
        input,
        snapshot,
        operationConfig,
        host.templates
      )
    )
  let draft: Awaited<ReturnType<typeof projectReply>>
  try {
    draft = await projectReply(prompt)
  } catch (error) {
    if (!(error instanceof WorkflowAuthoringError)) {
      throw error
    }
    const [diagnostic] = error.data.diagnostics
    if (
      !['invalid_response', 'invalid_workflow', 'invalid_proposal_reference'].includes(
        diagnostic.code
      )
    ) {
      throw error
    }
    draft = await projectReply(
      `${prompt}\nA previous draft was rejected. Validation diagnostic: ${encodePipelineJson(diagnostic.message)}\nReturn a new complete object. Prefer a simple plan with an automatic profile. If you cannot supply a valid plan, use workflow:null and put the requested components in proposals and missing.`
    )
  }
  signal?.throwIfAborted()
  return {
    contractVersion: 3 as const,
    ...draft,
    author: selectedAuthor
  } satisfies WorkflowAuthoringResult
}

async function workflowAuthorChatExecutor(
  runtime: OrcaRuntimeService,
  projectId: string,
  listing: AgentSessionModelCatalogResult | undefined,
  agent: string,
  model: string,
  probeChatProgram: boolean
) {
  const project = runtime.requireStore().getRepo(projectId)
  if (!project || !listing) {
    return null
  }
  try {
    const effective = await resolvePipelineV2Launch(
      {
        settings: runtime.requireStore().getSettings(),
        catalog: async () => listing,
        chatSupport: async () => {
          if (probeChatProgram) {
            return runtime.getStructuredAgentSessionCreateSupport(
              { repo: `id:${projectId}` },
              agent,
              {
                requireInstalledChatProgram: true
              }
            )
          }
          // The catalog proves model selection on this host. Preview checks the installed program.
          return {
            supported:
              structuredAgentRuntimeMetadata(agent)?.supportsLocation({
                executionHostId: 'local',
                wslDistro: null,
                workspaceId: '',
                workspaceKind: 'git-worktree'
              }) ?? false
          }
        }
      },
      {
        executor: {
          agent,
          surface: 'chat',
          model: { kind: 'explicit', id: model },
          session: { kind: 'fresh' }
        }
      },
      { id: projectId, path: project.path }
    )
    return effective.model === model ? { agent, id: model } : null
  } catch {
    return null
  }
}
