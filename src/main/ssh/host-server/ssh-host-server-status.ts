import type {
  SshManagedServerStatus,
  SshTarget
} from '../../../shared/remote-runtime/ssh/ssh-types'
import { isOwnedSshTargetId } from '../../../shared/execution-host/execution-host'
import { allowsDirectSshRelay } from '../../../shared/remote-runtime/ssh/managed-orcad-ssh-owner'

const statuses = new Map<string, SshManagedServerStatus>()
let servedListener: ((targetId: string) => void) | null = null

/** A settled decision that keeps the SSH session up: a managed server, or the legacy relay bridge. */
export function isSshHostServed(status: SshManagedServerStatus | undefined): boolean {
  return status?.kind === 'managed' || (status?.kind === 'relay' && status.bridged === true)
}

/** Connected but unmoved only while the legacy relay bridge serves relay terminals. */
export function isSshHostKeptForBridgedTerminals(
  status: SshManagedServerStatus | undefined
): boolean {
  return status?.kind === 'relay' && status.bridged === true
}

/** Restore on every served publisher: tunnel startup can serve a host without an SSH connect (#32484). */
export function setSshHostServedListener(listener: ((targetId: string) => void) | null): void {
  servedListener = listener
}

export function setSshHostServerStatus(targetId: string, status: SshManagedServerStatus): void {
  statuses.set(targetId, status)
  if (isSshHostServed(status)) {
    servedListener?.(targetId)
  }
}

export function getSshHostServerStatus(targetId: string): SshManagedServerStatus | undefined {
  return statuses.get(targetId)
}

export function clearSshHostServerStatus(targetId: string): void {
  statuses.delete(targetId)
}

/** True when a target should be persisted in activeConnectionIdsAtShutdown for direct SSH reconnect (#71865). */
export function isDirectSshReconnectTarget(
  targetId: string,
  target: Pick<SshTarget, 'orcadFence' | 'orcadProvisioning'> | undefined
): boolean {
  if (isOwnedSshTargetId(targetId)) {
    return false
  }
  const managedStatus = statuses.get(targetId)
  return !(
    (target && !allowsDirectSshRelay(target)) ||
    managedStatus?.kind === 'managed' ||
    managedStatus?.kind === 'setting-up'
  )
}
