import type { QwenUsageScanState } from '../../../../../shared/agent-usage/analytics/qwen-usage-types'

/** Renderer-synthesized: an older host has no Qwen provider, which is absence, not failure. */
export function qwenUsageHostUnsupportedState(): QwenUsageScanState {
  return {
    enabled: false,
    isScanning: false,
    lastScanStartedAt: null,
    lastScanCompletedAt: null,
    lastScanError: null,
    hasAnyQwenData: false,
    hostUnsupported: true
  }
}
