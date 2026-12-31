import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type { RemoteWorkspaceCall } from './remote-workspace-terminal-sleep'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { EphemeralVmRuntimeRecord } from '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'

/** Desktop access to paired hosts and VM suspend/resume; headless servers refuse those portions. */
export type WorkspaceSleepPlatform = {
  callEnvironment: (
    environmentId: string,
    method: string,
    params: unknown,
    timeoutMs: number
  ) => Promise<RuntimeRpcResponse<unknown>>
  /** Whether this host holds a recipe VM for the workspace. */
  ownsVm: (workspaceId: string) => boolean
  /** A host-gone retry needs the same recipe VM and a confirmed suspended state. */
  readVm?: (
    workspaceId: string
  ) => Pick<EphemeralVmRuntimeRecord, 'id' | 'status' | 'runtimeEnvironmentId'> | undefined
  suspendVm: (workspaceId: string, assertOwner?: () => void) => Promise<void>
  /** What a wake must honour from the moment it was accepted, before it waits its turn. */
  acceptWake: (workspaceId: string) => VmWakeRequest
  /** Resumes the VM if it is suspended; null when the workspace has none. */
  resumeVm: (
    workspaceId: string,
    request: VmWakeRequest
  ) => Promise<EphemeralVmRuntimeRecord | null>
}

/** What the user had asked of the VM's SSH host when the wake was accepted. The wake must not
 *  reconnect a host the user held disconnected then (`sshHeld`), nor one they disconnected while
 *  the wake waited or ran (a later `sshUserDisconnects`). */
export type VmWakeRequest = { sshHeld: boolean; sshUserDisconnects: number }

export class EnvironmentRefusal extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

/** The paired server's answer, as a call that throws its refusal with the code kept. */
export function environmentCall(platform: WorkspaceSleepPlatform | null, environmentId: string) {
  const call: RemoteWorkspaceCall = async (method, params, timeoutMs) => {
    if (!platform) {
      throw Object.assign(new Error('This host has no paired servers.'), {
        code: 'runtime_environment_unavailable'
      })
    }
    const response = await platform.callEnvironment(environmentId, method, params, timeoutMs)
    if (response.ok) {
      return response.result
    }
    const { code, message } = response.error
    // Local failures use the method as id instead of a wire request id. In particular,
    // WSL can report an offline or revoked pairing without contacting the host.
    if (response.id === method || response.id === 'runtime.manualDisconnect') {
      throw new RemoteRuntimeClientError(code, message)
    }
    // A refusal (even runtime_unavailable during an update) is an answer, not a transport
    // failure. Keep its code for older servers' method_not_found and argument fallbacks.
    throw new EnvironmentRefusal(code, message)
  }
  return call
}
