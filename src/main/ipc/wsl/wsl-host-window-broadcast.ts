/** WSL host events main sends every window: host status, and capability changes mid-run. */
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import {
  WSL_HOST_ADD_PROGRESS_CHANNEL,
  WSL_HOST_CAPABILITY_CHANNEL,
  WSL_HOST_STATUS_CHANNEL,
  type WslHostCapability,
  type WslHostStatus
} from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { onWslHostsNewWorkChanged } from '../../wsl/host-lifecycle/wsl-host-gate'
import { onWslMoveAutoMoveChanged } from '../../wsl/host-lifecycle/wsl-move-auto-move-policy'
import { onWslBridgeBackOnline } from '../../wsl/host-lifecycle/wsl-bridge-back-online'
import type { WslOrcadConnectionStatus } from '../../wsl/orcad/connection/wsl-orcad-connection-status'
import { wslHostAddProgress } from '../../wsl/host-lifecycle/connecting/wsl-host-connection-record'

export function wslHostWindowPublishers(
  broadcast: (channel: string, payload: unknown) => void = broadcastToAllWindows
) {
  return {
    publish(status: WslHostStatus) {
      broadcast(WSL_HOST_STATUS_CHANNEL, status)
    },
    publishAddProgress(distro: string, status: WslOrcadConnectionStatus) {
      const progress = wslHostAddProgress(distro, status)
      if (progress) {
        broadcast(WSL_HOST_ADD_PROGRESS_CHANNEL, progress)
      }
    }
  }
}

let stopCapabilityPush: (() => void) | null = null

/**
 * A block learned mid-run hides the offer and the add/move entry points without a relaunch; a
 * Stage 2 switch-off fixes the Add dialog's copy the same way, and offline projects come back online.
 */
export function pushWslHostCapabilityOnNewWorkChange(
  capability: () => WslHostCapability,
  broadcast: (channel: string, payload: unknown) => void = broadcastToAllWindows
): void {
  stopCapabilityPush?.()
  const push = (): void => broadcast(WSL_HOST_CAPABILITY_CHANNEL, capability())
  const stops = [
    onWslHostsNewWorkChanged(push),
    onWslMoveAutoMoveChanged(push),
    onWslBridgeBackOnline(push)
  ]
  stopCapabilityPush = () => stops.forEach((stop) => stop())
}
