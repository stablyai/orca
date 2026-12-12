import { captureStructuredExecutionOptions } from './structured-agent-session-execution-options'
import type { StructuredSendAdmissionParams } from '../delivery/structured-agent-session-send-admission'
import { randomUUID } from 'node:crypto'
import { finishedListingIds } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import {
  chooseRoutingModel,
  isRoutingTask,
  routingProvider
} from '../../../../shared/agent-accounts/model-routing-policy'
import type { ModelRoutingPolicy } from '../../../../shared/agent-accounts/model-routing-policy'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

export async function routeStructuredModel(
  deps: Pick<StructuredAgentSessionHostDeps, 'modelRoutingPolicy' | 'modelRoutingDecision'> & {
    modelCatalog?: Pick<NonNullable<StructuredAgentSessionHostDeps['modelCatalog']>, 'read'>
  },
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId' | 'options'>,
  options: AgentSessionExecutionOptions,
  retryAfterFailure = false
): Promise<AgentSessionExecutionOptions> {
  const policy: ModelRoutingPolicy | undefined = deps.modelRoutingPolicy?.()
  const configuredTask = record.options?.routingTask
  const task =
    retryAfterFailure && isRoutingTask(configuredTask)
      ? (
          {
            mechanical: 'routine',
            routine: 'complex',
            complex: 'high-stakes',
            'high-stakes': 'high-stakes'
          } as const
        )[configuredTask]
      : configuredTask
  if (!routingProvider(record.provider) || !isRoutingTask(task)) {
    return options
  }
  // An explicit send override remains a pin even when this chat otherwise follows policy.
  if (options.model && options.model !== record.options?.model) {
    return options
  }
  if (!policy?.enabled) {
    throw agentSessionRefusalError(
      'agent_session_operation_invalid',
      { reason: 'optionRejected' },
      'Automatic model routing is disabled. Enable it in Settings → Accounts, or pin a model for this chat.'
    )
  }
  const listing = await deps.modelCatalog?.read({
    agent: record.provider,
    sessionId: record.sessionId,
    inSessionWorkspace: true,
    waitForListing: true,
    verifiedOnly: true
  })
  const models = listing && listing.origin !== 'unknown' ? listing.models : []
  const selected = chooseRoutingModel(
    policy,
    record.provider,
    task,
    new Set(listing ? (finishedListingIds(listing) ?? []) : [])
  )
  const failure =
    deps.modelRoutingPolicy?.() !== policy
      ? 'Model policy changed during selection. Retry the message.'
      : !selected
        ? `No available approved model for ${task}. Review Settings → Accounts → Model routing, or pin a model.`
        : selected.effort &&
            !models
              .find((entry) => entry.id === selected.model)
              ?.efforts.some((entry) => entry.value === selected.effort)
          ? 'The approved effort is unavailable. Update Model routing in Settings → Accounts.'
          : null
  deps.modelRoutingDecision?.({
    id: randomUUID(),
    at: Date.now(),
    sessionId: record.sessionId,
    provider: record.provider,
    task,
    model: failure ? null : (selected?.model ?? null),
    reason:
      failure ??
      `Quality ${selected?.quality}; relative cost ${selected?.relativeCost}; ${selected?.evidence}`
  })
  if (failure || !selected) {
    throw agentSessionRefusalError(
      'agent_session_operation_invalid',
      { reason: 'optionRejected' },
      failure ?? 'No approved model.'
    )
  }
  // Model-specific speed/effort never follow a change to a different model.
  const {
    model: _model,
    effort: _effort,
    serviceTier: _tier,
    fastMode: _fast,
    ...retained
  } = options
  return {
    ...retained,
    model: selected.model,
    ...(selected.effort ? { effort: selected.effort } : {})
  }
}

export function modelRoutingReadFields(
  record: Pick<AgentSessionRecord, 'provider' | 'options'> | null
) {
  return record && routingProvider(record.provider)
    ? { routingTask: record.options?.routingTask ?? 'pinned' }
    : {}
}

export async function captureRoutedExecutionOptions(
  deps: Parameters<typeof routeStructuredModel>[0],
  ctx: Parameters<typeof captureStructuredExecutionOptions>[0],
  params: StructuredSendAdmissionParams,
  state: {
    record: Parameters<typeof routeStructuredModel>[1] | null | undefined
    stale: boolean
    switchesAgent: boolean
  }
) {
  if (state.stale) {
    return { options: undefined }
  }
  const captured = captureStructuredExecutionOptions(ctx, params.options, params.selection)
  if (!('refusal' in captured) && state.record && !state.switchesAgent) {
    captured.options = await routeStructuredModel(
      deps,
      state.record,
      captured.options,
      params.failedTurnContinuationOfTurnItemId !== undefined
    )
  }
  return captured
}
