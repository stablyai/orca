import type { WslMoveConnectWait, WslMoveHostDrop } from '#shared/wsl-move/wsl-move-host-drop'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import {
  isRecoverableRemoteRuntimeConnectionError,
  RUNTIME_RPC_QUEUE_OVERLOAD_CODE
} from '#shared/remote-runtime/remote-runtime-client-error-classification'
import {
  ORCAD_IDLE_STOP_CLOSE_CODE,
  ORCAD_STOPPING_CLOSE_CODE
} from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { recentWslOrcadConnectWait } from '../../../wsl/orcad/wsl-orcad-bridge-dials'
import { recentWslOrcadBridgeDrop } from '../../../wsl/orcad/wsl-orcad-bridge-drops'

const DROP_BY_CLOSE_CODE: ReadonlyMap<number, WslMoveHostDrop> = new Map([
  [ORCAD_IDLE_STOP_CLOSE_CODE, 'host_stopping'],
  [ORCAD_STOPPING_CLOSE_CODE, 'host_stopping'],
  [1013, 'host_full'],
  [1009, 'message_too_large'],
  [4001, 'host_refused']
])
// No close frame came: the reason, if any, is on Orca's side of the bridge.
const NO_CLOSE_FRAME: ReadonlySet<number> = new Set([1005, 1006])

/** Why the host dropped a call of a move; empty for any other failure. Ask right after it. */
export function wslMoveHostDropDetails(
  distro: string,
  error: unknown
): { hostDrop?: WslMoveHostDrop; connectWait?: WslMoveConnectWait } {
  const hostDrop = wslMoveHostDrop(distro, error)
  const connectWait = hostDrop === 'connect_timeout' ? recentWslOrcadConnectWait(distro) : undefined
  return { ...(hostDrop ? { hostDrop } : {}), ...(connectWait ? { connectWait } : {}) }
}

function wslMoveHostDrop(distro: string, error: unknown): WslMoveHostDrop | undefined {
  if (
    !(error instanceof RemoteRuntimeClientError) ||
    !isRecoverableRemoteRuntimeConnectionError(error)
  ) {
    return undefined
  }
  const { closeCode, code } = error
  if (closeCode !== undefined && !NO_CLOSE_FRAME.has(closeCode)) {
    return DROP_BY_CLOSE_CODE.get(closeCode) ?? 'closed_by_host'
  }
  if (code === 'remote_runtime_busy' || code === RUNTIME_RPC_QUEUE_OVERLOAD_CODE) {
    return 'busy'
  }
  const isUnsent = wasNotSent(error.data)
  if (code === 'runtime_timeout' && !isUnsent) {
    return 'reply_timeout'
  }
  return (
    recentWslOrcadBridgeDrop(distro) ??
    error.socketFailure ??
    (closeCode !== undefined
      ? 'connection_lost'
      : code === 'runtime_timeout'
        ? 'timeout_before_send'
        : 'other')
  )
}

function wasNotSent(data: unknown): boolean {
  return (
    typeof data === 'object' && data !== null && 'requestSent' in data && data.requestSent === false
  )
}
