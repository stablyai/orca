import { recordHostDescriptor } from './host-descriptor-store'
import { updateHostDescriptor } from './host-descriptor-persistence'
import { recordHostInstallation } from './direct-pairing-installations'
import type { ReportedHostDescriptor } from '../host-catalog/host-name-identity'
import type { HostStatusReply } from '../transport/hosts/host-status-reply-schema'

// Omit absent identity fields (undefined, not null) so status replies from older hosts keep saved IDs.
export function reportedDescriptorFromStatus(status: HostStatusReply): ReportedHostDescriptor {
  return {
    machineName: status.machineName?.trim() || null,
    platform: status.hostPlatform ?? null,
    machine: status.hostMachine ?? null,
    runtimeId: status.runtimeId?.trim() || undefined,
    installationId: status.hostDescriptor?.installationId?.trim() || undefined
  }
}

// Update live rows and persisted last-known descriptors together; best-effort bookkeeping must never gate connection.
export function recordHostDescriptorFromStatus(hostId: string, status: HostStatusReply): void {
  const descriptor = reportedDescriptorFromStatus(status)
  recordHostDescriptor(hostId, descriptor)
  recordHostInstallation(hostId, descriptor.installationId ?? null)
  void updateHostDescriptor(hostId, descriptor)
}
