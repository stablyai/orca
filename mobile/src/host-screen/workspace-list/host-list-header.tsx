import { useMemo, type ReactElement } from 'react'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { DesktopLinkPairingBanner } from '../../components/host-connection/DesktopLinkPairingBanner'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { DesktopWslHostNoticeLine } from '../../worktree/execution-hosts/desktop-wsl-host-notice'
import { desktopWslHostGaps } from '../../worktree/execution-hosts/server-host-health'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

/** The host list's title and the per-connection lines under it, with or without rows. */
export function HostListHeader({
  title,
  connState,
  linkBanner,
  onRepair,
  serverHosts,
  serverRows,
  hostName,
  fleetSection
}: {
  title: ReactElement | undefined
  connState: ConnectionState
  /** Chats are hidden until this phone pairs again from the desktop link. */
  linkBanner: boolean
  onRepair: () => void
  serverHosts: readonly MobileRelayHost[]
  /** Every server row the desktop listed, before search or filters narrow them. */
  serverRows: readonly Worktree[]
  hostName: string
  /** The coordinator's Fleet, right above its Bots, which lead the list. */
  fleetSection?: ReactElement | null
}) {
  // Why (#52540): under the title, so an empty, searched or filtered list all say it the same way.
  const wslHostGaps = useMemo(
    () => desktopWslHostGaps(serverHosts, serverRows, connState),
    [serverHosts, serverRows, connState]
  )
  return (
    <>
      {title}
      {linkBanner && connState === 'connected' ? (
        <DesktopLinkPairingBanner onRepair={onRepair} />
      ) : null}
      {wslHostGaps.length > 0 ? (
        <DesktopWslHostNoticeLine gaps={wslHostGaps} computerName={hostName} />
      ) : null}
      {fleetSection}
    </>
  )
}
