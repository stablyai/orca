import type { AppState } from '@/store/types'
import type { WslHostStatus } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { hasLeftoverServerFiles } from './wsl-host-set-aside'

/** The distro of a WSL host whose last status says it stopped; null for any other host. */
export function selectStoppedWslDistro(
  state: Pick<AppState, 'wslHostStatuses'>,
  environmentId: string | null | undefined
): string | null {
  const status = environmentId ? state.wslHostStatuses[environmentId] : undefined
  return status?.state === 'distro-stopped' ? status.distro : null
}

/** The stopped distro a person's Start is booting, from any window; null for a connect nobody asked for. */
export function selectUserStartingWslDistro(
  state: Pick<AppState, 'wslHostStatuses'>,
  environmentId: string | null | undefined
): string | null {
  const status = environmentId ? state.wslHostStatuses[environmentId] : undefined
  return status?.startingForUser ? status.distro : null
}

/** The distro a person's last start failed for; null where setting old server files aside is the way on. */
export function failedUserStartDistro(status: WslHostStatus | undefined): string | null {
  return status?.startFailedForUser && !hasLeftoverServerFiles(status) ? status.distro : null
}

/** The distro of a WSL host still connecting, such as after Start while it boots or updates its server. */
export function selectConnectingWslDistro(
  state: Pick<AppState, 'wslHostStatuses'>,
  environmentId: string | null | undefined
): string | null {
  const status = environmentId ? state.wslHostStatuses[environmentId] : undefined
  return status?.state === 'connecting' || status?.state === 'reconnecting' ? status.distro : null
}

/**
 * Whether a pane shows the stopped distro's Start card. A pane whose create failed has no server
 * yet and is still the workspace's; one on another server, or a host that cannot run, keeps its own
 * notice.
 */
export function paneShowsWslHostStoppedCard(args: {
  wslHostUnavailable: boolean
  stoppedWslDistro: string | null
  ownerEnvironmentId: string | null
  paneEnvironmentId: string | null | undefined
}): boolean {
  return (
    !args.wslHostUnavailable &&
    args.stoppedWslDistro !== null &&
    args.ownerEnvironmentId !== null &&
    (args.paneEnvironmentId == null || args.paneEnvironmentId === args.ownerEnvironmentId)
  )
}
