// Lost channels drop their sockets but keep the listener; tunnel reconnect logic owns recovery.
import { access } from 'node:fs/promises'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  classifyOrcadHostUnavailable,
  OrcadStdioBridgeUnavailableError
} from '../../orcad/diagnostics/orcad-host-unavailable'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import {
  checkOrcadStdioBridge,
  openOrcadStdioBridgeChannel,
  resolveOrcadStdioBridge,
  type OrcadStdioBridge
} from './orcad-stdio-bridge'
import {
  createOrcadBridgeSocketHandler,
  listenOrcadStdioBridge,
  OrcadStdioBridgeLoginLostError
} from './orcad-stdio-bridge-listener'

import type { RemoteCommandChannel } from '../install/remote-install-transport'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import type {
  PortForwardStartOptions,
  SshPortForwardProvider,
  StartedPortForward
} from '../../ssh/port-forwarding/ssh-port-forward-provider'

export type OrcadStdioBridgeDependencies = {
  resolveBridge: (conn: OrcadHostTransport, port: number) => Promise<OrcadStdioBridge>
  checkBridge: (
    conn: OrcadHostTransport,
    bridge: OrcadStdioBridge,
    requirement?: 'bridge' | 'destination',
    signal?: AbortSignal
  ) => Promise<unknown>
  openChannel: (
    conn: OrcadHostTransport,
    bridge: OrcadStdioBridge,
    signal?: AbortSignal
  ) => Promise<RemoteCommandChannel>
  /** The host answered that nothing listens on orcad's port. */
  onRefused?: (channel: RemoteCommandChannel) => void
  controlSocketExists: (path: string) => Promise<boolean>
}

export const ORCAD_STDIO_BRIDGE_DEPENDENCIES: OrcadStdioBridgeDependencies = {
  resolveBridge: resolveOrcadStdioBridge,
  checkBridge: (host, bridge, requirement, signal) =>
    checkOrcadStdioBridge(host, bridge, undefined, requirement, signal),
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

  /** Keep transient failures retryable without routing a socket on inconclusive evidence. */
  async prepareFallback(
    conn: SshConnection,
    options: PortForwardStartOptions,
    onOpenFailure?: () => void
  ) {
    const candidate = prepareBridge(conn, options, restoringSharedLogin(conn, this.dependencies))
    const lifetime = new AbortController()
    const { signal } = lifetime
    let unavailable = false
    const check = async (): Promise<boolean> => {
      if (unavailable || signal.aborted) {
        return false
      }
      try {
        const verdict = await waitForPromiseWithSignal(
          candidate.check('destination', signal),
          signal
        )
        return !signal.aborted && verdict === 'running'
      } catch (error) {
        unavailable = classifyOrcadHostUnavailable(error) !== null
        return false
      }
    }
    const ready = await check()
    if (unavailable) {
      return
    }
    let pending: Promise<boolean> | undefined
    const handler = candidate.handler(signal, onOpenFailure)
    return {
      accept: handler.accept,
      dispose: () => {
        lifetime.abort()
        handler.dispose()
      },
      ready,
      recheck: () => {
        // Concurrent sockets share one check, including any SSH login it requires.
        pending ??= check().finally(() => {
          pending = undefined
        })
        return pending
      }
    }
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
    checkBridge: async (host, bridge, requirement, signal) => {
      const verdict = await deps.checkBridge(host, bridge, requirement, signal)
      signal?.throwIfAborted()
      // Notes a login that may end before the first socket needs it.
      await hasEnded()
      return verdict
    },
    openChannel: async (host, bridge, signal) => {
      const ended = await hasEnded()
      signal?.throwIfAborted()
      if (ended) {
        restoring ??= deps.checkBridge(host, bridge, 'bridge', signal).finally(() => {
          restoring = null
        })
        const restored = await waitForPromiseWithSignal(restoring, signal)
        signal?.throwIfAborted()
        // The user's own ControlMaster may keep its socket at another path, so a missing one proves nothing by itself.
        if (restored !== 'running' && (await hasEnded())) {
          throw new OrcadStdioBridgeLoginLostError(
            'The shared SSH login ended and could not be restored.'
          )
        }
      }
      signal?.throwIfAborted()
      return deps.openChannel(host, bridge, signal)
    }
  }
}

export async function startOrcadStdioBridge(
  host: OrcadHostTransport,
  options: PortForwardStartOptions,
  deps: OrcadStdioBridgeDependencies,
  maxChannels?: number
): Promise<StartedPortForward> {
  const candidate = prepareBridge(host, options, deps, maxChannels)
  try {
    await candidate.check('bridge')
  } catch (error) {
    if (error instanceof OrcadStdioBridgeUnavailableError) {
      throw error
    }
    // Lost contact does not prove bridge absence; let new sockets resolve it again.
    console.warn('[ssh] Orca stdio bridge check was unverifiable:', error)
  }
  return candidate.listen()
}

function prepareBridge(
  host: OrcadHostTransport,
  options: PortForwardStartOptions,
  deps: OrcadStdioBridgeDependencies,
  maxChannels?: number
) {
  let bridge: Promise<OrcadStdioBridge> | null = null
  // Retry failed bridge resolution on the next socket.
  const resolveBridge = (): Promise<OrcadStdioBridge> => {
    bridge ??= deps.resolveBridge(host, options.remotePort).catch((error: unknown) => {
      bridge = null
      throw error
    })
    return bridge
  }
  const openChannel = async (signal?: AbortSignal) => {
    const resolved = await resolveBridge()
    signal?.throwIfAborted()
    return { channel: await deps.openChannel(host, resolved, signal), mode: resolved.mode }
  }
  return {
    check: async (requirement: 'bridge' | 'destination', signal?: AbortSignal) => {
      const resolved = await resolveBridge()
      signal?.throwIfAborted()
      return deps.checkBridge(host, resolved, requirement, signal)
    },
    handler: (signal: AbortSignal, onOpenFailure?: () => void) =>
      createOrcadBridgeSocketHandler(
        options,
        () => openChannel(signal),
        maxChannels,
        deps.onRefused,
        onOpenFailure
      ),
    listen: () => listenOrcadStdioBridge(options, openChannel, maxChannels, deps.onRefused)
  }
}
