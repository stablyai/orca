import { runtimeHostStatusBlockedReason } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  HostFoldersFailureReason,
  HostFoldersTimingBand
} from '../../../../shared/telemetry/schemas/telemetry-open-performance-schemas'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '../../runtime/rpc/calls/runtime-rpc-result'

function hostFoldersTimingBand(ms: number): HostFoldersTimingBand {
  return ms < 1_000 ? 'lt_1s' : ms < 3_000 ? 'lt_3s' : ms < 10_000 ? 'lt_10s' : 'over_10s'
}

function hostFoldersFailureReason(error: unknown): HostFoldersFailureReason {
  if (error instanceof RuntimeRpcCallError) {
    if (error.code === 'runtime_timeout' || error.code === 'timeout') {
      return 'timed_out'
    }
    return runtimeHostStatusBlockedReason(error.response) !== null ? 'refused' : 'unreachable'
  }
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return message.includes('timed out') || message.includes('timeout') ? 'timed_out' : 'unreachable'
}

export function recordHostFoldersLoad(elapsedMs: number): void {
  globalThis.window?.api?.telemetryCountOpen?.({
    kind: 'host_folders',
    band: hostFoldersTimingBand(elapsedMs)
  })
}

export function recordHostFoldersFailure(error: unknown): void {
  if (
    error instanceof RuntimeConnectionChangedBeforeSendError ||
    (error instanceof Error && error.name === 'AbortError')
  ) {
    return
  }
  globalThis.window?.api?.telemetryCountOpen?.({
    kind: 'host_folders_failed',
    reason: hostFoldersFailureReason(error)
  })
}
