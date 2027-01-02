import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionRewindSupport } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { supportsSessionAccountUsage } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import { AGENT_MODEL_CATALOG_PICKER_WAIT_MS } from '../../agent-model-catalog/agent-model-catalog-listing-waiters'
import {
  independentAgentModelCatalog,
  fillsLiveModelsFromCatalog
} from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  readStructuredAgentSessionOptionsAtRest,
  type StructuredAgentSessionOptionsReader
} from './structured-agent-session-resting-options'

import { structuredAgentSessionThreadGoalReport } from '../operations/structured-agent-session-thread-goal'
// Saved choices, catalog defaults and actual execution reports remain separate facts.

import type { AgentSessionOptionsResult } from '../../../../shared/agent-session/options/protocol/agent-session-options-result'
import {
  structuredAgentSessionCapabilityView,
  type StructuredAgentSessionRestingOptions as RestingOptions
} from './structured-agent-session-option-models'
import { structuredAgentSessionCapabilityReport } from './structured-agent-session-capability-report'
import { structuredAgentSessionCurrentOptions } from './structured-agent-session-current-options'
import {
  readStructuredAgentSessionLiveOptions,
  type StructuredAgentSessionLiveOptionsContext
} from './structured-agent-session-live-options-read'
import { structuredAgentSessionImmediatePermission } from './structured-agent-session-launch-permission'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { readStructuredSessionRecovery } from '../recovery/structured-agent-session-recovery-read'
import { fillUnknownModelEfforts } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-efforts'
import {
  isEndpointProfileAgent,
  type EndpointProfileAgent
} from '#shared/endpoint-profiles/endpoint-profile-types'
import { listedModelDescribing } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-listed-model'

/** A live child's own answer, or the answer at rest; the goal, usage and rewind either way. */
export async function readStructuredAgentSessionOptions(
  context: StructuredAgentSessionLiveOptionsContext &
    Pick<StructuredAgentSessionMutationContext, 'conversation'>,
  sessionId: string,
  reader: StructuredAgentSessionOptionsReader
): Promise<AgentSessionOptionsResult> {
  reader = reader.readsWithoutModel
    ? reader
    : { ...reader, deadline: reader.deadline ?? Date.now() + AGENT_MODEL_CATALOG_PICKER_WAIT_MS }
  const { adapter, agents, store } = context.deps
  const providerStamp = () => {
    const current = store.getConversation(sessionId)
    return current
      ? { provider: current.provider, switchFence: current.providerSwitchedAtFence ?? 0 }
      : null
  }
  const initialStamp = providerStamp()
  const assertSameProvider = (provider?: string) => {
    const current = providerStamp()
    if (
      (initialStamp &&
        (!current ||
          current.provider !== initialStamp.provider ||
          current.switchFence !== initialStamp.switchFence)) ||
      (provider !== undefined && current !== null && current.provider !== provider)
    ) {
      throw new Error('agent_session_options_provider_changed')
    }
  }
  const operation = context.deps.modelCatalog?.captureRead({
    agent: initialStamp?.provider ?? '',
    sessionId,
    savedOnly: reader.readsWithoutModel,
    deadline: reader.deadline
  })
  let read = await readStructuredAgentSessionLiveOptions(context, sessionId, operation, true)
  if (read.pending) {
    await read.pending.catch(() => undefined)
    assertSameProvider()
    read = await readStructuredAgentSessionLiveOptions(context, sessionId, operation, false)
  }
  assertSameProvider()
  const catalogScope = { records: read.records ?? null, operation }
  const live = read.options
  let rested: RestingOptions | undefined
  const atRest = async (): Promise<RestingOptions> =>
    (rested ??= await readStructuredAgentSessionOptionsAtRest(
      context.deps,
      sessionId,
      reader,
      catalogScope
    ))
  let options: Omit<AgentSessionOptionsResult, 'rewind'>
  if (live) {
    const {
      answeringFor: _answeringFor,
      catalogListing,
      effortFixed: _fixed,
      projectCurrent: _project,
      ...answer
    } = live
    options = answer
    // Fill missing live listings from saved catalog state; absent records keep the child’s answer.
    if (!catalogListing && !answer.listedModelIds && store.getConversation(sessionId)) {
      const { listedModelIds } = await atRest()
      options = listedModelIds ? { ...answer, listedModelIds } : answer
    }
  } else {
    const { inventory, fallback: _fallback, ...answer } = await atRest()
    options = { ...answer, ...(inventory.origin === 'unknown' ? { modelsKnown: false } : {}) }
  }
  // Earlier reads may have closed/reopened the handle.
  const session = await context.conversation(sessionId)
  const agent = session.params.provider
  const capabilities = agents.capabilities(agent)
  const restingOptions = await atRest()
  const recovery = await readStructuredSessionRecovery(session, context, sessionId)
  const { floor, goalSource, contextUsage } = await session.journal.reads.optionsContext(
    capabilities?.contextUsage === true
  )
  const contextFloor = floor ? { contextFloor: floor } : {}
  if (live && fillsLiveModelsFromCatalog(agent)) {
    const listed = restingOptions.inventory.origin === 'unknown' ? null : restingOptions.inventory
    options = {
      ...options,
      models: fillUnknownModelEfforts(options.models, listed?.models ?? []),
      // A current model without Fast must not hide it for the listed models that have it.
      ...(!options.fastModeSupport && listed?.fastModeSupport
        ? { fastModeSupport: listed.fastModeSupport }
        : {})
    }
  }
  const resting = live ? restingOptions : null
  const definition = agents.definition(agent)
  assertSameProvider(agent)
  const record = store.getConversation(sessionId)
  const permissionMode = record
    ? structuredAgentSessionImmediatePermission(context.deps, record)
    : null
  const phase = record?.rewind?.phase
  const selected = resting ?? options
  const independent = independentAgentModelCatalog(agent)
  const displayDefault =
    resting && independent
      ? (resting.inventory.origin === 'unknown' ? resting.fallback : resting.inventory.models).find(
          (row) => row.isDefault
        )?.id
      : undefined
  const { model, saved, current, acceptedInputSources, defaulted, confirmed, reportedEffort } =
    structuredAgentSessionCurrentOptions({
      agent,
      restingRules: definition?.restingOptions,
      stored: record?.options ?? {},
      reported: options,
      selected,
      restingOptions,
      displayDefault,
      projectCurrent: live?.projectCurrent
    })
  if (
    live?.answeringFor &&
    saved.model === live.answeringFor &&
    current.model !== live.current.model
  ) {
    current.answeringModel = live.current.model
  }
  if (independent) {
    const { inventory, fallback, listedModelIds } = restingOptions
    if (saved.model === undefined && current.model && inventory.origin !== 'unknown') {
      current.model =
        listedModelDescribing(inventory.models, undefined, current.model)?.id ?? current.model
    }
    const { listedServiceTiers: _tiers, ...view } = structuredAgentSessionCapabilityView(
      agent,
      inventory,
      current.model,
      fallback,
      live?.fastModeSupport?.supported === false &&
        live.fastModeSupport.reason !== 'model-not-supported'
        ? live.fastModeSupport
        : undefined
    )
    options = {
      ...options,
      ...view,
      ...(inventory.origin === 'unknown' ? { modelsKnown: false } : {}),
      listedModelIds,
      current
    }
    const projected =
      live && (saved.serviceTier !== undefined || saved.fastMode !== undefined)
        ? adapter.projectOptions?.(sessionId, {
            ...saved,
            ...(model ? { model } : {})
          })
        : undefined
    if (projected?.options.serviceTier !== undefined) {
      current.serviceTier = projected.options.serviceTier
    }
  }
  const result: AgentSessionOptionsResult = {
    ...options,
    ...(record
      ? {
          agent: record.provider,
          providerSwitchedAtFence: record.providerSwitchedAtFence ?? 0
        }
      : {}),
    ...recovery,
    ...structuredAgentSessionCapabilityReport({
      agent,
      capabilities,
      liveSteering: definition?.liveSteering === true,
      live,
      reported: options
    }),
    ...(supportsSessionAccountUsage(record) ? { accountUsage: true as const } : {}),
    ...(live?.effortFixed
      ? {
          models: options.models.map(({ effortsKnown: _unknown, ...row }) => ({
            ...row,
            efforts: []
          }))
        }
      : {}),
    current: {
      ...current,
      acceptedInputSources,
      reportedModel: undefined,
      ...(reportedEffort !== undefined ? { reportedEffort } : {}),
      defaulted,
      confirmed,
      ...(options.current.fastModeState ? { fastModeState: options.current.fastModeState } : {}),
      ...(confirmed?.length ? { confirmed } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(live && options.current.reportedPermissionMode !== undefined
        ? { reportedPermissionMode: options.current.reportedPermissionMode }
        : { reportedPermissionMode: undefined })
    },
    rewind: rewindAfterMove(
      phase === 'prepared' || phase === 'provider-succeeded'
        ? { supported: false, reason: 'outcome-unknown' }
        : (adapter.rewindSupport?.(sessionId, agent) ?? {
            supported: false,
            reason: 'unsupported'
          }),
      record?.movedFrom?.through,
      session.journal.physicalCursor().epoch
    ),
    ...structuredAgentSessionThreadGoalReport(capabilities?.threadGoal === true, goalSource, {
      ...contextFloor,
      afterFence: record?.providerContextBoundary?.afterFence
    }),
    ...(contextUsage ? { contextUsage: { current: contextUsage, ...contextFloor } } : {})
  }
  return isEndpointProfileAgent(agent) ? onChatEndpointProfile(result, agent, sessionId) : result
}

/** A chat bound to an endpoint profile lists that profile's models, whatever is selected now. */
async function onChatEndpointProfile(
  result: AgentSessionOptionsResult,
  agent: EndpointProfileAgent,
  sessionId: string
): Promise<AgentSessionOptionsResult> {
  const { chatEndpointProfilePicker, chatOptionsOnEndpointProfile } =
    await import('../../../endpoint-profiles/endpoint-profile-model-picker')
  const picker = await chatEndpointProfilePicker(agent, sessionId)
  return picker ? chatOptionsOnEndpointProfile(result, agent, picker) : result
}

function rewindAfterMove(
  support: AgentSessionRewindSupport,
  through: AgentJournalCursor | undefined,
  epoch: string
): AgentSessionRewindSupport {
  return through?.epoch === epoch ? { ...support, inheritedThrough: through.sequence } : support
}
