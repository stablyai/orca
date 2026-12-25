import type { OrcadManagedUpdateOffer } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { requireManagedOrcadEnvironment } from './orcad-managed-runtime-context'
import {
  isSshUserDisconnected,
  sshUserDisconnectCount
} from '../../ssh/connection/ssh-user-disconnect'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectCount
} from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'

export class OrcadUpdateDisconnectedError extends Error {
  constructor() {
    super('This server was disconnected. Connect and check for updates again.')
  }
}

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
    throw new OrcadUpdateDisconnectedError()
  }
}

export function assertManagedOrcadOffer(
  { environment, deployment }: Awaited<ReturnType<typeof requireManagedOrcadEnvironment>>,
  offer: OrcadManagedUpdateOffer
): void {
  if (
    offer.sshTargetId !== deployment.sshTargetId ||
    offer.sshTargetGeneration !== deployment.sshTargetGeneration ||
    offer.pairingRevision !== (environment.pairingRevision ?? environment.createdAt)
  ) {
    throw new Error('The server changed. Check for updates again.')
  }
}
