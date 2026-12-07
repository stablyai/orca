import type { ReactElement } from 'react'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { DesktopLinkPairingBanner } from '../../components/host-connection/DesktopLinkPairingBanner'
import {
  DesktopWslHostNoticeLine,
  useDesktopWslHostNotice
} from '../../worktree/execution-hosts/desktop-wsl-host-notice'

/** The host list's title and the per-connection lines under it, with or without rows. */
export function HostListHeader({
  title,
  linkBanner,
  onRepair,
  serverHosts,
  hostName
}: {
  title: ReactElement | undefined
  /** Chats are hidden until this phone pairs again from the desktop link. */
  linkBanner: boolean
  onRepair: () => void
  serverHosts: readonly MobileRelayHost[]
  hostName: string
}) {
  // Why (#52540): under the title, so an empty, searched or filtered list all say it the same way.
  const wslHostNotice = useDesktopWslHostNotice(serverHosts, hostName)
  return (
    <>
      {title}
      {linkBanner ? <DesktopLinkPairingBanner onRepair={onRepair} /> : null}
      {wslHostNotice ? <DesktopWslHostNoticeLine notice={wslHostNotice} /> : null}
    </>
  )
}
