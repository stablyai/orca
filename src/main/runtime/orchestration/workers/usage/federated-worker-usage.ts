import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import {
  agentUsageProvider,
  unavailableAgentUsage
} from '../../../../usage/agent-window/agent-window-usage'
import { OrchestrationError } from '../../orchestration-error'
import type { FederatedWorkerUsageRead } from './worker-usage-recorder'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

const READ_TIMEOUT_MS = 15_000
const UNAVAILABLE_REASONS: readonly AutomationRunUsage['unavailableReason'][] = [
  'provider_unsupported',
  'remote_usage_unavailable',
  'usage_not_enabled',
  'scan_failed',
  'no_matching_session',
  'ambiguous_session'
]

const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** The server's answer, rebuilt field by field; null when it is not a usage record. */
function readUsage(
  value: unknown,
  provider: AutomationRunUsage['provider']
): AutomationRunUsage | null {
  if (!isRecord(value)) {
    return null
  }
  const usage = value
  if (usage.status === 'unavailable') {
    const reason = UNAVAILABLE_REASONS.find((known) => known === usage.unavailableReason)
    return reason
      ? unavailableAgentUsage(
          Date.now(),
          provider,
          reason,
          text(usage.unavailableMessage) ?? 'The paired server has no usage for this worker.'
        )
      : null
  }
  const input = count(usage.inputTokens)
  const cacheRead = count(usage.cacheReadTokens)
  if (usage.status !== 'known' || input === null || cacheRead === null) {
    return null
  }
  return {
    status: 'known',
    provider,
    model: text(usage.model),
    inputTokens: input,
    outputTokens: count(usage.outputTokens),
    cacheReadTokens: cacheRead,
    cacheWriteTokens: count(usage.cacheWriteTokens),
    reasoningOutputTokens: count(usage.reasoningOutputTokens),
    totalTokens: count(usage.totalTokens),
    estimatedCostUsd: count(usage.estimatedCostUsd),
    estimatedCostSource: usage.estimatedCostSource === 'api_equivalent' ? 'api_equivalent' : null,
    providerSessionId: text(usage.providerSessionId),
    attribution: 'provider_session_time_window',
    collectedAt: Date.now(),
    unavailableReason: null,
    unavailableMessage: null
  }
}

/** Reads a paired-server worker's usage from that server; an unreachable one is retried later. */
export function federatedWorkerUsageReader(runtime: {
  callOrchestrationWorkerServer: (
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number
  ) => Promise<unknown>
}): FederatedWorkerUsageRead {
  return async (environmentId, request) => {
    const provider = agentUsageProvider(request.agent)
    try {
      const result = await runtime.callOrchestrationWorkerServer(
        environmentId,
        'orchestration.federationWorkerUsage',
        request,
        READ_TIMEOUT_MS
      )
      return (
        readUsage(result, provider) ??
        unavailableAgentUsage(
          Date.now(),
          provider,
          'remote_usage_unavailable',
          'The paired server sent no usable usage for this worker.'
        )
      )
    } catch (error) {
      const olderHost = isMethodMissing(error, HOSTS_BEFORE.v1_4_330)
      if (
        olderHost ||
        (error instanceof OrchestrationError && error.code === 'dispatch_not_found')
      ) {
        return unavailableAgentUsage(
          Date.now(),
          provider,
          'remote_usage_unavailable',
          olderHost
            ? 'Update Orca on the paired server to read its workers’ usage.'
            : 'The paired server no longer holds this worker.'
        )
      }
      return unavailableAgentUsage(
        Date.now(),
        provider,
        'scan_failed',
        'The paired server could not be reached for this worker’s usage.'
      )
    }
  }
}
