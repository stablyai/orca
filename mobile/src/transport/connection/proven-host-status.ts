import type { HostStatusGates } from './host-status-gates'
import type { HostStatusReply } from '../hosts/host-status-reply-schema'

// Per-mount marker so only a fresh full desktop reply from this host mount sets `hostStatusComplete`.
const completeHostStatuses = new WeakSet<HostStatusReply>()

export function markCompleteShellHostStatus(status: HostStatusReply): HostStatusReply {
  const marked: HostStatusReply = { ...status }
  completeHostStatuses.add(marked)
  return marked
}

export function isCompleteShellHostStatus(status: HostStatusReply | null | undefined): boolean {
  return status != null && completeHostStatuses.has(status)
}

/** The status fields a proven gate came from, for a page that would otherwise ask again; null while unproven. */
export function provenHostStatus(gates: HostStatusGates): HostStatusReply | null {
  if (gates.statusPending || !gates.statusReadable) {
    return null
  }
  return {
    protocolVersion: gates.hostProtocolWindow.protocolVersion,
    minCompatibleMobileVersion: gates.hostProtocolWindow.minCompatibleMobileVersion,
    capabilities: gates.hostCapabilities,
    floatingWorkspaceEnabled: gates.floatingWorkspaceEnabled,
    ...(gates.desktopAppVersion ? { appVersion: gates.desktopAppVersion } : {}),
    ...(gates.hostPlatform ? { hostPlatform: gates.hostPlatform } : {}),
    ...(gates.hostInstallationId
      ? { hostDescriptor: { installationId: gates.hostInstallationId } }
      : {}),
    ...(gates.hostUpdateSupport ? { remoteUpdateSupport: gates.hostUpdateSupport } : {}),
    ...(gates.agentSessionsHidden === true ? { agentSessionsHidden: true } : {})
  }
}
