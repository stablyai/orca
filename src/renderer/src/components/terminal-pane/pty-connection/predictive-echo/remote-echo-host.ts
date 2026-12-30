import { useAppStore } from '@/store/index'
import { parseRoutableExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'

function isLocalWslRuntimeEnvironment(runtimeEnvironmentId: string | null | undefined): boolean {
  if (!runtimeEnvironmentId) {
    return false
  }
  const env = useAppStore
    .getState()
    .runtimeEnvironments?.find((entry) => entry.id === runtimeEnvironmentId)
  return env !== undefined && isWslHostRuntimeEnvironment(env)
}

export function isRemotePredictiveEchoHost(params: {
  executionHostId?: string | null
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
}): boolean {
  if (params.connectionId) {
    return true
  }
  const parsed = parseRoutableExecutionHostId(params.executionHostId)
  if (parsed?.kind === 'ssh') {
    return true
  }
  if (params.runtimeEnvironmentId) {
    return !isLocalWslRuntimeEnvironment(params.runtimeEnvironmentId)
  }
  if (!parsed || parsed.kind === 'local') {
    return false
  }
  return !isLocalWslRuntimeEnvironment(parsed.environmentId)
}

/** Intercept direct non-query transport writes (shortcuts, paste, drop, quick commands) outside `forwardPtyInput`. */
export function wrapRemoteDrivingWrites(
  transport: PtyTransport,
  isForwarded: () => boolean,
  onDirectDrivingWrite: (data: string) => void
): PtyTransport {
  const sendInput: PtyTransport['sendInput'] = (data, inputKind) => {
    if (inputKind !== 'query-reply' && !isForwarded()) {
      onDirectDrivingWrite(data)
    }
    return transport.sendInput(data, inputKind)
  }
  const sendInputAccepted = transport.sendInputAccepted
  return {
    ...transport,
    sendInput,
    ...(sendInputAccepted
      ? {
          sendInputAccepted: (data, inputKind, options) => {
            if (inputKind !== 'query-reply' && !isForwarded()) {
              onDirectDrivingWrite(data)
            }
            return sendInputAccepted.call(transport, data, inputKind, options)
          }
        }
      : {})
  }
}
