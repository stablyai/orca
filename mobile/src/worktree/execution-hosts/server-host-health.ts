// A relayed server's health as its workspace pill says it; no transport, so list builders can read it.
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getExecutionHostVmStateHealth,
  type ExecutionHostHealth
} from '#shared/execution-host/execution-host-health'
import type { Translate } from '../../i18n/mobile-i18n'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { getHostHealthBadgeLabel } from './worktree-host-health'

/** Refused pairings (`access-revoked` or `server-replaced`) must withdraw prior host facts. */
export function isRelayedHostPairingRefused(host: Pick<MobileRelayHost, 'blockedReason'>): boolean {
  return host.blockedReason === 'access-revoked' || host.blockedReason === 'server-replaced'
}

export function serverHostHealth(host: MobileRelayHost): ExecutionHostHealth {
  return host.relay === 'update-needed' ? 'blocked' : host.health
}

/** The desktop's own WSL host that only the desktop can bring up: stopped, or not ready there. */
export type ServerHostDesktopReach = 'stopped' | 'unavailable'

export function serverHostDesktopReach(host: MobileRelayHost): ServerHostDesktopReach | undefined {
  if (host.stoppedOnDesktop) {
    return 'stopped'
  }
  return host.unavailableOnDesktop ? 'unavailable' : undefined
}

// Why: a phone never starts or connects the desktop's own WSL host, so the badge says where to.
export function serverHostHealthLabel(host: MobileRelayHost, t: Translate): string | undefined {
  const reach = serverHostDesktopReach(host)
  if (reach !== undefined) {
    return reach === 'stopped'
      ? t('worktree.serverHostHealth.startOnComputer', 'Start on computer')
      : t('worktree.serverHostHealth.openOnComputer', 'Open on computer')
  }
  if (host.vmState !== undefined && host.relay !== 'ready') {
    return getHostHealthBadgeLabel(getExecutionHostVmStateHealth(host.vmState), t, host.vmState)
  }
  // Why: an update fixes neither a refused pairing nor a different server.
  if (isRelayedHostPairingRefused(host)) {
    return getHostHealthBadgeLabel('error', t)
  }
  return undefined
}

export function serverHostHealthLabels(
  hosts: readonly MobileRelayHost[],
  t: Translate
): ReadonlyMap<ExecutionHostId, string> {
  return new Map(
    hosts.flatMap((host) => {
      const label = serverHostHealthLabel(host, t)
      return label ? [[host.hostId, label] as const] : []
    })
  )
}

/** Why the desktop's own WSL host lists no rows on this phone right now. */
export type DesktopWslHostGap = {
  hostId: ExecutionHostId
  /** Absent from desktops that predate `wsl` in the list: the notice names the label as is. */
  distro?: string
  label: string
  reason: ServerHostDesktopReach | 'update-needed'
}

// Why (#52540): projects moved onto the WSL host, so its absence must not read as an empty desktop.
// A host the desktop hides on purpose (WSL off, removed) is never listed, so it never shows here.
// Rows it still lists carry their own pill, and an offline phone's cached list can't say what the
// desktop's host is doing now.
export function desktopWslHostGaps(
  hosts: readonly MobileRelayHost[],
  rows: readonly { hostId?: string }[],
  connState: ConnectionState
): DesktopWslHostGap[] {
  if (connState !== 'connected' || hosts.length === 0) {
    return []
  }
  const listing = new Set(rows.map((row) => row.hostId))
  return hosts.flatMap((host) => {
    // A flagged host reads 'connecting' (the desktop drops its status), so health can't rule it out.
    if (listing.has(host.hostId)) {
      return []
    }
    const reason =
      serverHostDesktopReach(host) ??
      (host.wsl && host.relay === 'update-needed' ? 'update-needed' : undefined)
    if (!reason) {
      return []
    }
    const distro = host.wsl?.distro
    return [{ hostId: host.hostId, label: host.label, ...(distro ? { distro } : {}), reason }]
  })
}

/** The name a notice gives the host: an older desktop sends no distro, and its label says WSL. */
export function desktopWslHostGapName(gap: DesktopWslHostGap, t: Translate): string {
  return gap.distro
    ? t('worktree.desktopWslHostNotice.distroHost', 'WSL distro {{distro}}', { distro: gap.distro })
    : gap.label
}
