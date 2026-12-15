/** D2: each accepted loopback socket owns a pinned-Node wsl.exe stdio bridge. Avoid WSL localhost forwarding, whose startup refusal window and network-mode dependence make it unreliable. */
import {
  observeWslTopodBridgeChannel,
  type WslTopodBridgeChannelEvents
} from './wsl-topod-bridge-activity'
import type { TopodHostTransport } from '../../managed-server/install/topod-host-transport'
import {
  TOPOD_STDIO_BRIDGE_DEPENDENCIES,
  startTopodStdioBridge,
  type TopodStdioBridgeDependencies
} from '../../managed-server/lifecycle/topod-stdio-bridge-provider'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import { wasWslDistroLastSeenRunningSettled } from '../discovery/wsl-background-distro-gate'
import { WSL_UNC_RUNNING_LEASE_MS } from '../filesystem/wsl-path-blocked-distro'
import { assertWslUncPathRunning } from '../filesystem/wsl-unc-access-gate'

// One wsl.exe per socket and no SSH MaxSessions to share; this only bounds a leaky client's spawns.
const WSL_TOPOD_STDIO_BRIDGE_MAX_CHANNELS = 64

export type WslTopodStdioBridgeOptions = {
  environmentId: string
  /** The distro each bridge child runs in; a dial is refused while it is stopped (E9). */
  distro: string
  /** topod's loopback port inside the distro. */
  remotePort: number
  /** 0 picks a free one. */
  localPort: number
  label: string
  /** Each bridged socket's lifetime, for the liveness watch that rides the desktop's sockets. */
  events?: WslTopodBridgeChannelEvents
}

export function listenWslTopodStdioBridge(
  transport: TopodHostTransport,
  options: WslTopodStdioBridgeOptions,
  dependencies: TopodStdioBridgeDependencies = TOPOD_STDIO_BRIDGE_DEPENDENCIES
): Promise<StartedPortForward> {
  const { distro, events } = options
  return startTopodStdioBridge(
    transport,
    {
      id: `wsl-topod:${options.environmentId}`,
      connectionId: options.environmentId,
      localHost: '127.0.0.1',
      localPort: options.localPort,
      remoteHost: '127.0.0.1',
      remotePort: options.remotePort,
      label: options.label
    },
    {
      ...dependencies,
      openChannel: async (conn, bridge) => {
        // Without a live bridge, an external stop can go unnoticed and the next spawn would boot WSL.
        if (
          !events?.proving() ||
          !wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: WSL_UNC_RUNNING_LEASE_MS })
        ) {
          await assertWslUncPathRunning('', distro, { fresh: true })
        }
        const channel = await dependencies.openChannel(conn, bridge)
        return events ? observeWslTopodBridgeChannel(channel, events) : channel
      }
    },
    WSL_TOPOD_STDIO_BRIDGE_MAX_CHANNELS
  )
}

type WslTopodStdioBridgeListen = (
  transport: TopodHostTransport,
  options: WslTopodStdioBridgeOptions
) => Promise<StartedPortForward>

/** A persisted local port may be taken by now; a free one beats no connection. */
export async function listenWslTopodStdioBridgeOnPreferredPort(
  transport: TopodHostTransport,
  options: WslTopodStdioBridgeOptions,
  listen: WslTopodStdioBridgeListen = listenWslTopodStdioBridge
): Promise<StartedPortForward> {
  try {
    return await listen(transport, options)
  } catch (error) {
    if (options.localPort === 0) {
      throw error
    }
    console.warn(
      `[wsl] Could not rebind local port ${options.localPort}; picking another:`,
      error instanceof Error ? error.message : error
    )
    return listen(transport, { ...options, localPort: 0 })
  }
}
