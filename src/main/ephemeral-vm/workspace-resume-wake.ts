import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { findWorkspaceEphemeralVmRuntime } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-runtime'
import { getRuntimeOwnedSshTargetId } from '../ssh/targets/ssh-target-runtime-ownership'
import {
  isSshUserDisconnected,
  sshUserDisconnectCount
} from '../ssh/connection/ssh-user-disconnect'
import type { VmWakeRequest } from '../runtime/workspaces/sleep/workspace-sleep-platform'

/** The wake request for a workspace's VM, taken when the wake is accepted. */
export function acceptEphemeralVmWorkspaceWake(workspaceId: string): VmWakeRequest {
  const runtime = findWorkspaceEphemeralVmRuntime(
    getAppEnvironment().getPath('userData'),
    workspaceId
  )
  if (!runtime) {
    return { sshHeld: false, sshUserDisconnects: 0 }
  }
  const targetId = getRuntimeOwnedSshTargetId(runtime.id)
  return {
    sshHeld: isSshUserDisconnected(targetId),
    sshUserDisconnects: sshUserDisconnectCount(targetId)
  }
}
