import {
  summarizeAgentContextUsage,
  type AgentSessionInfoSummary
} from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  AGENT_SESSION_EFFORT_MAX_LENGTH,
  AGENT_SESSION_MODEL_ID_MAX_LENGTH
} from '#shared/agent-session/options/protocol/agent-session-execution-options'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import { normalizeOptionalField } from '#shared/agent-status/contracts/agent-status-field-normalization'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'

export const AGENT_REASONING_EFFORT_MAX_LENGTH = AGENT_SESSION_EFFORT_MAX_LENGTH

type RuntimeEffectiveOptions = {
  modelId?: string
  fallbackModelId?: string
  reasoningEffort?: string
  effortReported?: boolean
  reportRevision: number
}

const childEffectiveOptions = new WeakMap<
  StructuredAgentSessionProviderChild,
  RuntimeEffectiveOptions
>()

export function normalizeEffectiveModelId(value: string | null | undefined): string | null {
  const normalized = normalizeOptionalField(value, AGENT_SESSION_MODEL_ID_MAX_LENGTH)
  if (!normalized || normalized === 'default') {
    return null
  }
  return normalized
}

export function normalizeEffectiveEffort(value: string | null | undefined): string | null {
  return normalizeOptionalField(value, AGENT_REASONING_EFFORT_MAX_LENGTH) ?? null
}

/** Monotonic count of provider option reports observed for this running child. */
export function effectiveOptionsReportRevision(
  child: StructuredAgentSessionProviderChild | null | undefined
): number {
  return child ? (childEffectiveOptions.get(child)?.reportRevision ?? 0) : 0
}

/** Tracks what the running provider child actually runs with, including agent-picked defaults. */
export function noteStructuredAgentSessionEffectiveOptions(
  child: StructuredAgentSessionProviderChild,
  reported: AgentSessionOptionsResult['current']
): void {
  const previous = childEffectiveOptions.get(child)
  const next: RuntimeEffectiveOptions = {
    ...previous,
    reportRevision: (previous?.reportRevision ?? 0) + 1
  }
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

/** Keeps in-memory effective model/effort in sync after an idle `setOption` succeeds without
 *  overwriting provider-applied values or a newer `options-reported` event. */
export function noteStructuredAgentSessionAppliedOption(
  child: StructuredAgentSessionProviderChild,
  input: {
    key: string
    value: string
    applied?: void | Readonly<Record<string, string>>
    expectedReportRevision?: number
  }
): void {
  const previous = childEffectiveOptions.get(child)
  if (
    input.expectedReportRevision !== undefined &&
    (previous?.reportRevision ?? 0) !== input.expectedReportRevision
  ) {
    return
  }
  const baseRevision = previous?.reportRevision ?? 0
  if (input.applied && typeof input.applied === 'object') {
    const hasModel = 'model' in input.applied
    const hasEffort = 'effort' in input.applied
    if (!hasModel && !hasEffort) {
      return
    }
    const next: RuntimeEffectiveOptions = { ...previous, reportRevision: baseRevision }
    if (hasModel) {
      const modelId = normalizeEffectiveModelId(input.applied.model)
      if (modelId) {
        if (modelId !== previous?.modelId && !hasEffort) {
          next.reasoningEffort = undefined
          next.effortReported = false
        }
        next.modelId = modelId
        next.fallbackModelId = undefined
      }
    }
    if (hasEffort) {
      next.reasoningEffort = normalizeEffectiveEffort(input.applied.effort) ?? undefined
      next.effortReported = true
    }
    childEffectiveOptions.set(child, next)
    return
  }
  if (input.key === 'model') {
    const modelId = normalizeEffectiveModelId(input.value)
    if (!modelId) {
      return
    }
    childEffectiveOptions.set(child, {
      ...previous,
      reportRevision: baseRevision,
      modelId,
      fallbackModelId: undefined,
      ...(modelId !== previous?.modelId
        ? { reasoningEffort: undefined, effortReported: false }
        : {})
    })
    return
  }
  if (input.key === 'effort') {
    childEffectiveOptions.set(child, {
      ...previous,
      reportRevision: baseRevision,
      reasoningEffort: normalizeEffectiveEffort(input.value) ?? undefined,
      effortReported: true
    })
  }
}

/** Updates a running child's live effective model/effort when a turn runs with new options
 *  (e.g. Codex turn/start), without clobbering an active fallbackModel or a newer provider report. */
export function noteStructuredAgentSessionRanEffectiveOptions(
  child: StructuredAgentSessionProviderChild,
  ran: Readonly<Record<string, string>>,
  options?: { expectedReportRevision?: number; fromExecution?: boolean }
): void {
  const previous = childEffectiveOptions.get(child)
  if (
    options?.expectedReportRevision !== undefined &&
    (previous?.reportRevision ?? 0) !== options.expectedReportRevision
  ) {
    return
  }
  const modelId = normalizeEffectiveModelId(ran.model)
  const effort = normalizeEffectiveEffort(ran.effort)
  if (!modelId && !effort) {
    return
  }
  const next: RuntimeEffectiveOptions = {
    ...previous,
    reportRevision: previous?.reportRevision ?? 0
  }
  if (modelId) {
    const modelChanged = modelId !== previous?.modelId
    next.modelId = modelId
    if (options?.fromExecution) {
      next.fallbackModelId = undefined
    }
    if (modelChanged && !effort) {
      next.reasoningEffort = undefined
      next.effortReported = false
    }
  }
  if (effort) {
    next.reasoningEffort = effort
    next.effortReported = true
  }
  childEffectiveOptions.set(child, next)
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
