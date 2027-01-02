import { getManagedOrcadSshTargetId } from '#shared/execution-host/managed-orcad-execution-host'
import type { ManagedOrcadEnvironmentSummary } from '#shared/execution-host/managed-orcad-execution-host'
import { getManagedOrcadFenceEnvironmentId } from '#shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import { isSharedWithPairedClients } from '#shared/remote-runtime/ssh/ssh-paired-client-sharing'
import { getSshTargetRegistryStore } from './ssh-target-registry'

const listeners = new Set<() => void>()

/** The SSH target whose managed server this environment is, shared with the desktops and browsers
 *  paired to this computer unless its owner turned that off; null for any other. */
export function sshTargetIdSharedWithClients(
  environment: ManagedOrcadEnvironmentSummary
): string | null {
  const targetId = getManagedOrcadSshTargetId(environment)
  const target = targetId ? getSshTargetRegistryStore()?.getTarget(targetId) : undefined
  return target &&
    isSharedWithPairedClients(target) &&
    getManagedOrcadFenceEnvironmentId(target) === environment.id
    ? target.id
    : null
}

/** Fires when a host starts or stops being shared, so live relayed links are checked again. */
export function onSshClientSharingChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifySshClientSharingChanged(): void {
  listeners.forEach((listener) => listener())
}
