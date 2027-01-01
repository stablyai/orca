/** Each accepted loopback socket owns a pinned-Node wsl.exe stdio bridge. Avoid WSL localhost forwarding, whose startup refusal window and network-mode dependence make it unreliable. */
import {
  noteWslOrcadBridgeKilledUnasked,
  observeWslOrcadBridgeChannel,
  type WslOrcadBridgeChannelEvents
} from './wsl-orcad-bridge-activity'
import { watchWslOrcadBridgeDial } from './wsl-orcad-bridge-dials'
import {
  noteWslOrcadBridgeDrop,
  timeWslOrcadRunningCheck,
  type WslOrcadBridgeDrop
} from './wsl-orcad-bridge-drops'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import {
  ORCAD_STDIO_BRIDGE_DEPENDENCIES,
  startOrcadStdioBridge,
  type OrcadStdioBridgeDependencies
} from '../../managed-server/lifecycle/stdio-bridge/orcad-stdio-bridge-provider'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import {
  wasWslDistroLastSeenRunningSettled,
  wasWslDistroMayHaveStoppedSince
} from '../discovery/wsl-background-distro-gate'
import { settleQueuedWslExits } from '../execution/wsl-running-witness'
import { WSL_UNC_RUNNING_LEASE_MS } from '../filesystem/wsl-path-blocked-distro'
import {
  assertWslUncPathRunning,
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../filesystem/wsl-unc-access-gate'

// One wsl.exe per socket and no SSH MaxSessions to share; this only bounds a leaky client's spawns.
const WSL_ORCAD_STDIO_BRIDGE_MAX_CHANNELS = 64
const MAX_RUNNING_READS_PER_DIAL = 3

export type WslOrcadStdioBridgeOptions = {
  environmentId: string
  /** The distro each bridge child runs in; a dial is refused while it is stopped. */
  distro: string
  /** orcad's loopback port inside the distro. */
  remotePort: number
  /** 0 picks a free one. */
  localPort: number
  label: string
  /** Each bridged socket's lifetime, for the liveness watch that rides the desktop's sockets. */
  events?: WslOrcadBridgeChannelEvents
  /** The distro runs but orcad doesn't; `openedAt` (performance.now()) is when that bridge opened. */
  onRefused?: (openedAt: number) => void
}

export async function listenWslOrcadStdioBridge(
  transport: OrcadHostTransport,
  options: WslOrcadStdioBridgeOptions,
  dependencies: OrcadStdioBridgeDependencies = ORCAD_STDIO_BRIDGE_DEPENDENCIES
): Promise<StartedPortForward> {
  const { distro, events, onRefused } = options
  const openedAt = new WeakMap<RemoteCommandChannel, number>()
  // A connect's own short-lived bridges have no events; their refusals say nothing about the host's.
  const noteDrop = (drop: WslOrcadBridgeDrop): void => {
    if (events) {
      noteWslOrcadBridgeDrop(distro, drop)
    }
  }
  const forward = await startOrcadStdioBridge(
    transport,
    {
      id: `wsl-orcad:${options.environmentId}`,
      connectionId: options.environmentId,
      localHost: '127.0.0.1',
      localPort: options.localPort,
      remoteHost: '127.0.0.1',
      remotePort: options.remotePort,
      label: options.label
    },
    {
      ...dependencies,
      onRefused: (channel) => {
        noteDrop('server_not_listening')
        onRefused?.(openedAt.get(channel) ?? performance.now())
      },
      ...(events ? { watchDial: () => watchWslOrcadBridgeDial(distro) } : {}),
      openChannel: async (conn, bridge, dial) => {
        dial?.waitFor('running_check')
        // Without a live bridge, an external stop can go unnoticed and the next spawn would boot WSL.
        const bridgeProvesRunning = (): boolean =>
          events?.proving() === true &&
          // A sibling still open proves nothing once one dropped: a stop ends them one by one.
          wasWslDistroLastSeenRunningSettled(distro, {
            maxAgeMs: Math.min(WSL_UNC_RUNNING_LEASE_MS, performance.now() - events.lastDropAt())
          })
        let trusted = bridgeProvesRunning()
        if (trusted) {
          await settleQueuedWslExits()
          trusted = bridgeProvesRunning()
        }
        if (!trusted) {
          await timeWslOrcadRunningCheck(distro, () =>
            assertRunningSinceLastDrop(distro, events)
          ).catch((error: unknown) => {
            noteDrop(
              error instanceof WslDistroStoppedError ? 'distro_stopped' : 'distro_unverified'
            )
            throw error
          })
        }
        dial?.waitFor('bridge_not_ready')
        const channel = noteWslOrcadBridgeKilledUnasked(
          await dependencies.openChannel(conn, bridge).catch((error: unknown) => {
            noteDrop('bridge_start_failed')
            throw error
          }),
          distro
        )
        openedAt.set(channel, performance.now())
        return events ? observeWslOrcadBridgeChannel(channel, events) : channel
      }
    },
    WSL_ORCAD_STDIO_BRIDGE_MAX_CHANNELS
  )
  const close = (): Promise<void> => {
    if (events?.proving()) {
      noteDrop('closed_by_orca')
    }
    return forward.close()
  }
  return { ...forward, close, dispose: () => void close() }
}

/** Reads the running list until one that began after the last sign of a stop names the distro. */
async function assertRunningSinceLastDrop(
  distro: string,
  events: WslOrcadBridgeChannelEvents | undefined
): Promise<void> {
  for (let reads = 0; reads < MAX_RUNNING_READS_PER_DIAL; reads += 1) {
    const startedAt = performance.now()
    await assertWslUncPathRunning('', distro, { fresh: true })
    await settleQueuedWslExits()
    const dropped = events !== undefined && events.lastDropAt() >= startedAt
    if (!dropped && !wasWslDistroMayHaveStoppedSince(distro, startedAt)) {
      return
    }
  }
  throw new WslDistroUnverifiableError(distro)
}

type WslOrcadStdioBridgeListen = (
  transport: OrcadHostTransport,
  options: WslOrcadStdioBridgeOptions
) => Promise<StartedPortForward>

/** A persisted local port may be taken by now; a free one beats no connection. */
export async function listenWslOrcadStdioBridgeOnPreferredPort(
  transport: OrcadHostTransport,
  options: WslOrcadStdioBridgeOptions,
  listen: WslOrcadStdioBridgeListen = listenWslOrcadStdioBridge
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
