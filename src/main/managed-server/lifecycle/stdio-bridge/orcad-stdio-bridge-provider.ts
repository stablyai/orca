// Lost channels drop their sockets but keep the listener; tunnel reconnect logic owns recovery.
import { access } from 'node:fs/promises'
import { OrcadStdioBridgeUnavailableError } from '../../../orcad/diagnostics/orcad-host-unavailable'
import type { OrcadHostTransport } from '../../install/orcad-host-transport'
import {
  checkOrcadStdioBridge,
  openOrcadStdioBridgeChannel,
  resolveOrcadStdioBridge,
  type OrcadStdioBridge
} from './orcad-stdio-bridge'
import {
  listenOrcadStdioBridge,
  OrcadStdioBridgeLoginLostError,
  type OrcadStdioBridgeDial
} from './orcad-stdio-bridge-listener'

import type { RemoteCommandChannel } from '../../install/remote-install-transport'
import type { SshConnection } from '../../../ssh/connection/ssh-connection'
import type {
  PortForwardStartOptions,
  SshPortForwardProvider,
  StartedPortForward
} from '../../../ssh/port-forwarding/ssh-port-forward-provider'

export type OrcadStdioBridgeDependencies = {
  resolveBridge: (conn: OrcadHostTransport, port: number) => Promise<OrcadStdioBridge>
  checkBridge: (conn: OrcadHostTransport, bridge: OrcadStdioBridge) => Promise<unknown>
  openChannel: (
    conn: OrcadHostTransport,
    bridge: OrcadStdioBridge,
    dial?: OrcadStdioBridgeDial
  ) => Promise<RemoteCommandChannel>
  /** The host answered that nothing listens on orcad's port. */
  onRefused?: (channel: RemoteCommandChannel) => void
  watchDial?: () => OrcadStdioBridgeDial
  controlSocketExists: (path: string) => Promise<boolean>
}

export const ORCAD_STDIO_BRIDGE_DEPENDENCIES: OrcadStdioBridgeDependencies = {
  resolveBridge: resolveOrcadStdioBridge,
  checkBridge: checkOrcadStdioBridge,
  openChannel: openOrcadStdioBridgeChannel,
  controlSocketExists: (path) =>
    access(path).then(
      () => true,
      () => false
    )
}

export class OrcadStdioBridgePortForwardProvider implements SshPortForwardProvider {
  constructor(
    private readonly dependencies: OrcadStdioBridgeDependencies = ORCAD_STDIO_BRIDGE_DEPENDENCIES
  ) {}

  canHandle(conn: SshConnection): boolean {
    return conn.getClient() !== null || conn.usesSystemSshTransport()
  }

  start(conn: SshConnection, options: PortForwardStartOptions): Promise<StartedPortForward> {
    return startOrcadStdioBridge(conn, options, restoringSharedLogin(conn, this.dependencies))
  }
}

/** After the shared login ends, every waiting socket would log in, and ask, by itself; one login must serve them all. */
function restoringSharedLogin(
  conn: SshConnection,
  deps: OrcadStdioBridgeDependencies
): OrcadStdioBridgeDependencies {
  // Stays false where ssh cannot share a login; each socket must then log in by itself.
  let wasUp = false
  let restoring: Promise<unknown> | null = null
  const hasEnded = async (): Promise<boolean> => {
    const socketPath = conn.sharedLoginSocketPath()
    if (socketPath === null) {
      return false
    }
    // OpenSSH removes this socket when the login behind it ends.
    const isUp = await deps.controlSocketExists(socketPath)
    wasUp ||= isUp
    return wasUp && !isUp
  }
  return {
    ...deps,
    checkBridge: async (host, bridge) => {
      const verdict = await deps.checkBridge(host, bridge)
      // Notes a login that may end before the first socket needs it.
      await hasEnded()
      return verdict
    },
    openChannel: async (host, bridge) => {
      if (await hasEnded()) {
        restoring ??= deps.checkBridge(host, bridge).finally(() => {
          restoring = null
        })
        // The user's own ControlMaster may keep its socket at another path, so a missing one proves nothing by itself.
        if ((await restoring) !== 'running' && (await hasEnded())) {
          throw new OrcadStdioBridgeLoginLostError(
            'The shared SSH login ended and could not be restored.'
          )
        }
      }
      return deps.openChannel(host, bridge)
    }
  }
}

export async function startOrcadStdioBridge(
  host: OrcadHostTransport,
  options: PortForwardStartOptions,
  deps: OrcadStdioBridgeDependencies,
  maxChannels?: number
): Promise<StartedPortForward> {
  let bridge: Promise<OrcadStdioBridge> | null = null
  // Retry failed bridge resolution on the next socket.
  const resolveBridge = (): Promise<OrcadStdioBridge> => {
    bridge ??= deps.resolveBridge(host, options.remotePort).catch((error: unknown) => {
      bridge = null
      throw error
    })
    return bridge
  }
  try {
    await deps.checkBridge(host, await resolveBridge())
  } catch (error) {
    if (error instanceof OrcadStdioBridgeUnavailableError) {
      throw error
    }
    // Lost contact does not prove bridge absence; let new sockets resolve it again.
    console.warn('[ssh] Orca stdio bridge check was unverifiable:', error)
  }
  return listenOrcadStdioBridge(
    options,
    async (dial) => {
      const resolved = await resolveBridge()
      return { channel: await deps.openChannel(host, resolved, dial), mode: resolved.mode }
    },
    maxChannels,
    deps.onRefused,
    deps.watchDial
  )
}
