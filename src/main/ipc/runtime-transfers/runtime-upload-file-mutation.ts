import { relayedWslHostCall } from '../../runtime/environments/relayed-wsl/relayed-wsl-host-calls'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'

export function callRuntimeUploadFileMutation(
  userDataPath: string,
  call: Parameters<typeof relayedWslHostCall>[1] & {
    method: 'files.writeBase64Chunk' | 'files.delete'
    wake?: boolean
  }
): ReturnType<typeof callRuntimeEnvironment> {
  return (
    relayedWslHostCall(userDataPath, call) ??
    callRuntimeEnvironment(
      userDataPath,
      call.selector,
      call.method,
      call.params,
      call.timeoutMs,
      call.expectedEnvironmentPairingRevision,
      undefined,
      {
        expectedEnvironmentRuntimeId: call.expectedEnvironmentRuntimeId,
        signal: call.signal,
        wake: call.wake,
        personAsked: call.personAsked,
        onDispatched: call.onDispatched,
        background: call.background
      }
    )
  )
}
