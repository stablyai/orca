import { observeRemoteOutcome } from '@/diagnostics/telemetry/remote-outcome-telemetry'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  LOCAL_USAGE_READINGS_HOST_ID,
  parseUsageReadingsSnapshot,
  type UsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'

export type UsageHistory = {
  owner: string
  snapshot: UsageReadingsSnapshot | null
  tooOld?: boolean
}

export function historyForOwner(history: UsageHistory | null, owner: string) {
  return history?.owner === owner ? history : null
}

export async function readUsageHistory(owner: string): Promise<UsageHistory> {
  if (owner === LOCAL_USAGE_READINGS_HOST_ID) {
    const snapshot = await window.api.rateLimits.getReadings?.(owner).catch(() => null)
    return { owner, snapshot: snapshot ?? null }
  }
  try {
    const result = await callRuntimeRpc(
      { kind: 'environment', environmentId: owner },
      'accounts.usageHistory',
      undefined,
      { timeoutMs: 30000 }
    )
    const snapshot = parseUsageReadingsSnapshot(result)?.snapshot ?? null
    observeRemoteOutcome(snapshot ? 'usage_history_ok' : 'usage_history_failed')
    return { owner, snapshot }
  } catch (error) {
    const tooOld = hasRuntimeRpcErrorCode(error, 'method_not_found')
    observeRemoteOutcome(tooOld ? 'usage_history_host_too_old' : 'usage_history_failed')
    return { owner, snapshot: null, tooOld }
  }
}
