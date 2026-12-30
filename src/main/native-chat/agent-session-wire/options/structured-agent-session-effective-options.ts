import {
  summarizeAgentContextUsage,
  type AgentSessionInfoSummary
} from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import {
  AGENT_MODEL_MAX_LENGTH,
  normalizeOptionalField
} from '#shared/agent-status/contracts/agent-status-field-normalization'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'

export const AGENT_REASONING_EFFORT_MAX_LENGTH = 64

type RuntimeEffectiveOptions = {
  modelId?: string
  fallbackModelId?: string
  reasoningEffort?: string
  effortReported?: boolean
}

const childEffectiveOptions = new WeakMap<
  StructuredAgentSessionProviderChild,
  RuntimeEffectiveOptions
>()

export function normalizeEffectiveModelId(value: string | null | undefined): string | null {
  const normalized = normalizeOptionalField(value, AGENT_MODEL_MAX_LENGTH)
  if (!normalized || normalized === 'default') {
    return null
  }
  return normalized
}

export function normalizeEffectiveEffort(value: string | null | undefined): string | null {
  return normalizeOptionalField(value, AGENT_REASONING_EFFORT_MAX_LENGTH) ?? null
}

/** Tracks what the running provider child actually runs with, including agent-picked defaults. */
export function noteStructuredAgentSessionEffectiveOptions(
  child: StructuredAgentSessionProviderChild,
  reported: AgentSessionOptionsResult['current']
): void {
  const previous = childEffectiveOptions.get(child)
  const next: RuntimeEffectiveOptions = { ...previous }
  let changed = false
  if ('fallbackModel' in reported) {
    next.fallbackModelId = normalizeEffectiveModelId(reported.fallbackModel) ?? undefined
    changed = true
  }
  if ('model' in reported) {
    const modelId = normalizeEffectiveModelId(reported.model)
    if (modelId) {
      if (modelId !== previous?.modelId) {
        next.modelId = modelId
        if (!('reportedEffort' in reported) && !('effort' in reported)) {
          next.reasoningEffort = undefined
          next.effortReported = false
        }
      }
      changed = true
    }
  }
  if ('reportedEffort' in reported || 'effort' in reported) {
    next.reasoningEffort =
      normalizeEffectiveEffort(reported.reportedEffort ?? reported.effort) ?? undefined
    next.effortReported = true
    changed = true
  }
  if (changed) {
    childEffectiveOptions.set(child, next)
  }
}

/** Keeps in-memory effective model/effort in sync after an idle `setOption` succeeds. */
export function noteStructuredAgentSessionAppliedOption(
  child: StructuredAgentSessionProviderChild,
  key: string,
  value: string
): void {
  if (key !== 'model' && key !== 'effort') {
    return
  }
  const previous = childEffectiveOptions.get(child)
  if (key === 'model') {
    const modelId = normalizeEffectiveModelId(value)
    if (!modelId) {
      return
    }
    childEffectiveOptions.set(child, {
      ...previous,
      modelId,
      fallbackModelId: undefined,
      ...(modelId !== previous?.modelId
        ? { reasoningEffort: undefined, effortReported: false }
        : {})
    })
    return
  }
  childEffectiveOptions.set(child, {
    ...previous,
    reasoningEffort: normalizeEffectiveEffort(value) ?? undefined,
    effortReported: true
  })
}

export function readStructuredAgentSessionInfoSummary(input: {
  record: Pick<AgentSessionConversationView, 'options'> | null | undefined
  child: StructuredAgentSessionProviderChild | null | undefined
  contextFacts: AgentSessionContextUsage | null | undefined
}): AgentSessionInfoSummary {
  const live = input.child ? childEffectiveOptions.get(input.child) : undefined
  const recordModel = normalizeEffectiveModelId(input.record?.options?.model)
  const recordEffort = normalizeEffectiveEffort(input.record?.options?.effort)
  const reportModel =
    input.contextFacts?.used?.kind === 'report' && input.contextFacts.used.model !== 'unknown'
      ? normalizeEffectiveModelId(input.contextFacts.used.model)
      : null
  const modelId = live?.fallbackModelId ?? live?.modelId ?? recordModel ?? reportModel ?? null
  const reasoningEffort = live?.effortReported
    ? (live.reasoningEffort ?? null)
    : (live?.reasoningEffort ?? recordEffort ?? null)
  return {
    modelId,
    reasoningEffort,
    contextUsage: summarizeAgentContextUsage(input.contextFacts)
  }
}
