import { normalizeMachineName } from '#shared/remote-runtime/host-metadata/machine-name'
import { recordHostDescriptor } from './host-descriptor-store'
import { updateHostDescriptor } from './host-descriptor-persistence'
import { recordHostInstallation } from './direct-pairing-installations'
import type { HostStatusReply } from '../transport/hosts/host-status-reply-schema'

// Update live rows and persisted last-known descriptors together; best-effort bookkeeping must never gate connection.
export function recordHostDescriptorFromStatus(
  hostId: string,
  status: HostStatusReply,
  options?: { endpointReplacement?: boolean }
): void {
  const installationId = status.hostDescriptor?.installationId?.trim() || null
  const descriptor = {
    machineName: normalizeMachineName(status.machineName) || null,
    platform: status.hostPlatform ?? null,
    machine: status.hostMachine ?? null,
    installationId
  }
  recordHostDescriptor(hostId, descriptor)
  recordHostInstallation(hostId, installationId, status.runtimeId, options)
  void updateHostDescriptor(hostId, descriptor)
}
