import type { BackendConnectionPurpose } from '../../../../../shared/backend/backend-service-contract'
import type { CopilotUsageScanState } from '../../../../../shared/agent-usage/analytics/copilot-usage-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

// Hosts that predate Copilot usage reject `copilotUsage:*` with this usage-service message.
const UNSUPPORTED_USAGE_OPERATION = /usage operation is not supported/i

export function isUnsupportedUsageOperationError(error: unknown): boolean {
  return error instanceof Error && UNSUPPORTED_USAGE_OPERATION.test(error.message)
}

/** Renderer-synthesized: an older host has no Copilot provider, which is absence, not failure. */
export function copilotUsageHostUnsupportedState(): CopilotUsageScanState {
  return {
    enabled: false,
    isScanning: false,
    lastScanStartedAt: null,
    lastScanCompletedAt: null,
    lastScanError: null,
    hasAnyCopilotData: false,
    hostUnsupported: true
  }
}

type CopilotScanStateApi = {
  getScanState: (purpose?: BackendConnectionPurpose) => Promise<CopilotUsageScanState>
  setEnabled: (args: { enabled: boolean }) => Promise<CopilotUsageScanState>
}

/**
 * Older remotes still advertise usage.analytics.v1, so the capability cannot gate Copilot without
 * hiding every provider. Map their unsupported-operation refusal to an absent provider instead.
 *
 * Wrap every target, including `local`: web clients with no selected environment still RPC through
 * the local-shaped API to a paired runtime that may reject Copilot usage.
 */
export function withCopilotHostSupport<Api extends CopilotScanStateApi>(
  _target: RuntimeClientTarget,
  api: Api
): Api {
  const absentOnUnsupported = (error: unknown): CopilotUsageScanState => {
    if (isUnsupportedUsageOperationError(error)) {
      return copilotUsageHostUnsupportedState()
    }
    throw error
  }
  return {
    ...api,
    getScanState: (purpose?: BackendConnectionPurpose) =>
      api.getScanState(purpose).catch(absentOnUnsupported),
    setEnabled: (args: { enabled: boolean }) => api.setEnabled(args).catch(absentOnUnsupported)
  }
}
