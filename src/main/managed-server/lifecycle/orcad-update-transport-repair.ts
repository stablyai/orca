import type { OrcadSshDeploymentLink } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { managedOrcadDisconnectRevision } from './orcad-managed-update-disconnect'
import { rebuildOrcadManagedTunnel } from './orcad-managed-tunnel'

type SshBinding = Pick<OrcadSshDeploymentLink, 'sshTargetId' | 'sshTargetGeneration'>
type Repair = SshBinding & { version: string; disconnectRevision: string; pairingRevision: number }
const repairs = new Map<string, Repair>()
const key = (path: string, id: string) => JSON.stringify([path, id])

export function recordOrcadUpdateTransportRepair(path: string, id: string, repair: Repair): void {
  repairs.set(key(path, id), repair)
}

export function currentOrcadUpdateTransportRepair(
  path: string,
  id: string,
  deployment: SshBinding,
  version?: string | null
) {
  const repair = repairs.get(key(path, id))
  return repair &&
    (version === undefined || repair.version === version) &&
    repair.sshTargetId === deployment.sshTargetId &&
    repair.sshTargetGeneration === deployment.sshTargetGeneration &&
    repair.disconnectRevision === managedOrcadDisconnectRevision(id, deployment.sshTargetId)
    ? repair
    : undefined
}

export function finishOrcadUpdateTransportRepair(path: string, id: string, repair: Repair): void {
  if (repairs.get(key(path, id)) === repair) {
    repairs.delete(key(path, id))
  }
}

export async function repairOrcadUpdateTransport(
  path: string,
  id: string,
  deployment: SshBinding,
  repair: Repair,
  invalidateTransport: (id: string) => Promise<void> | void,
  checkConnection?: () => void
): Promise<void> {
  const stillPending = () =>
    currentOrcadUpdateTransportRepair(path, id, deployment, repair.version) === repair
  try {
    await rebuildOrcadManagedTunnel(path, id, () => {
      checkConnection?.()
      return stillPending()
    })
  } finally {
    if (stillPending()) {
      await invalidateTransport(id)
    }
  }
  finishOrcadUpdateTransportRepair(path, id, repair)
}
