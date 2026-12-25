import type { OrcadSshDeploymentLink } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { managedOrcadDisconnectRevision } from './orcad-managed-update-disconnect'

type SshBinding = Pick<OrcadSshDeploymentLink, 'sshTargetId' | 'sshTargetGeneration'>
type Repair = SshBinding & { version: string; disconnectRevision: string }
const repairs = new Map<string, Repair>()
const key = (path: string, id: string) => JSON.stringify([path, id])

export function recordOrcadUpdateTransportRepair(path: string, id: string, repair: Repair): void {
  repairs.set(key(path, id), repair)
}

export function currentOrcadUpdateTransportRepair(
  path: string,
  id: string,
  deployment: SshBinding,
  version: string | null
) {
  const repair = repairs.get(key(path, id))
  return repair &&
    repair.version === version &&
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
