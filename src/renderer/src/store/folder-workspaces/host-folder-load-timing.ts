import { runtimeHostStatusBlockedReason } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  HostFoldersFailureReason,
  HostFoldersTimingBand
} from '../../../../shared/telemetry/schemas/telemetry-open-performance-schemas'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '../../runtime/rpc/calls/runtime-rpc-result'

export class ReplacedFolderWorkspaceReadError extends Error {
  constructor() {
    super('The folder workspace read that replaced this one did not land.')
    this.name = 'ReplacedFolderWorkspaceReadError'
  }
}

function hostFoldersTimingBand(ms: number): HostFoldersTimingBand {
  return ms < 1_000 ? 'lt_1s' : ms < 3_000 ? 'lt_3s' : ms < 10_000 ? 'lt_10s' : 'over_10s'
}

function hostFoldersFailureReason(error: unknown): HostFoldersFailureReason {
  if (error instanceof RuntimeRpcCallError) {
    if (error.code === 'runtime_timeout' || error.code === 'timeout') {
      return 'timed_out'
    }
    if (runtimeHostStatusBlockedReason(error.response) !== null) {
      return 'refused'
    }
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
  const send = globalThis.window?.api?.telemetryCountOpen
  if (
    !send ||
    error instanceof RuntimeConnectionChangedBeforeSendError ||
    error instanceof ReplacedFolderWorkspaceReadError ||
    (error instanceof Error && error.name === 'AbortError')
  ) {
    return
  }
  send({ kind: 'host_folders_failed', reason: hostFoldersFailureReason(error) })
}
