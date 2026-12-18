import {
  isSshUserDisconnected,
  sshUserDisconnectCount
} from '../../ssh/connection/ssh-user-disconnect'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectCount
} from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'

export function managedOrcadDisconnectRevision(environmentId: string, targetId: string): string {
  return JSON.stringify([
    sshUserDisconnectCount(targetId),
    runtimeEnvironmentManualDisconnectCount(environmentId)
  ])
}

export function assertManagedOrcadConnected(
  environmentId: string,
  targetId: string,
  revision?: string
): void {
  if (
    isSshUserDisconnected(targetId) ||
    isRuntimeEnvironmentManuallyDisconnected(environmentId) ||
    (revision !== undefined && revision !== managedOrcadDisconnectRevision(environmentId, targetId))
  ) {
    throw new Error('This server was disconnected. Connect and check for updates again.')
  }
}
