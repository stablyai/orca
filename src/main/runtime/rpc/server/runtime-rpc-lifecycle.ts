import { ensureHostInstanceIdentity, type HostIdentityOutcome } from '../../host-instance-identity'
import {
  loadHostDescriptor,
  publishHostDescriptor
} from '../../hosts/platform-probe/host-descriptor'
import {
  loadOrCreateE2EEKeypair,
  matchesStoredE2EEKeypair,
  type StoredE2EEKeypair
} from './pairing/e2ee-keypair'
import { isHostQuitPending, isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import type { ServeNetworkSourceGuardArgs } from './serve-network-source-policy'
import type { WebSocketTransport } from '../transports/websocket/ws-transport'

import type { MobileDesktopRelayHosts } from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from '../../mobile-desktop-relay/mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from '../../mobile-desktop-relay/on-demand-server-worktree-rows'
import { getHostDisplayLabelOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import {
  pendingVmCheckouts,
  publishPendingVmCheckoutRepoChanges
} from '../../../ephemeral-vm/pending-vm-checkouts'

import { stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { UnixSocketTransport } from '../transports/unix-socket-transport'
import {
  createRuntimeTransportMetadata,
  runtimeSocketDirs,
  sweepOrphanedRuntimeSockets
} from './runtime-rpc-socket-metadata'
import {
  daemonSocketDirIsTrusted,
  ensureDaemonSocketDir
} from '../../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { isBrowserEngineSidecarLaunch } from '../callers/browser-engine-sidecar-launch'
import { readRuntimeMetadata, retryMetadataLock } from './runtime-metadata'
import { RuntimeRpcRequestAdmission } from './runtime-rpc-request-admission'

/** Owns discovery, request limits and the Unix socket or named pipe for the entire session. */
export class RuntimeRpcLocalServer extends RuntimeRpcRequestAdmission {
  listenerShutdown = new AbortController()
  keypair?: StoredE2EEKeypair | null
  private descriptor?: Awaited<ReturnType<typeof loadHostDescriptor>>

  get peerKey(): string | null {
    return this.keypair?.publicKeyB64 ?? null
  }

  // Rotation and key generation are startup-only, including when a rotation was deferred.
  async initializeLocalIdentity(): Promise<void> {
    if (this.keypair === undefined) {
      try {
        ensureServerIdentity(this.userDataPath)
        this.keypair = loadOrCreateE2EEKeypair(this.userDataPath)
      } catch (error) {
        console.error('[runtime] Failed to initialize the host identity:', error)
        this.keypair = null
      }
    }
    await this.publishIdentity()
  }

  async publishIdentity() {
    if (this.descriptor === undefined && this.keypair) {
      this.runtime.notifyBotShareHostKeyReady()
      this.descriptor = await loadHostDescriptor(this.userDataPath)
      publishHostDescriptor(this.runtime.getRuntimeId(), this.descriptor)
    }
    return this.descriptor ?? null
  }

  private relayHosts: MobileDesktopRelayHosts | null = null
  private mobileRelayHostCatalog: MobileRelayHostCatalog | null = null
  private detachPairedServerRows: (() => void) | null = null
  private detachRelayHostsChanges: (() => void) | null = null

  // Desktop sidebar and plugin workspace context use the host catalog even without a phone.
  attachRelayHosts(hosts: MobileDesktopRelayHosts | null): MobileRelayHostCatalog | null {
    if (hosts === this.relayHosts) {
      return this.mobileRelayHostCatalog
    }
    this.relayHosts = hosts
    const { pairedServerRows } = this.runtime
    this.detachPairedServerRows?.()
    this.detachPairedServerRows = hosts && pairedServerRows ? pairedServerRows.attach(hosts) : null
    this.mobileRelayHostCatalog = hosts
      ? new MobileRelayHostCatalog({
          hosts,
          serverRows: pairedServerRows ?? new OnDemandServerWorktreeRows(hosts),
          hostLabelOverrides: () =>
            getHostDisplayLabelOverrides(this.runtime.requireStore().getSettings()),
          getWorkspaceSession: (hostId) => this.runtime.getWorkspaceSessionForHost(hostId),
          recipeEnvironmentsFor: (hostId) =>
            this.runtime.describeRecipeWorkspaceEnvironments(hostId),
          pendingVmCheckouts: () => pendingVmCheckouts.current()
        })
      : null
    this.detachRelayHostsChanges?.()
    const mobileRelayHostCatalog = this.mobileRelayHostCatalog
    const detachers = [
      mobileRelayHostCatalog?.publishListChanges({
        onClientEvent: (listener) =>
          this.runtime.onClientEvent(listener, { consumesTerminalSideEffects: false }),
        changed: () => this.runtime.notifyRelayHostsChanged()
      }),
      mobileRelayHostCatalog?.publishRowChanges((hostId) =>
        this.runtime.notifyRelayHostRowsChanged(hostId)
      ),
      mobileRelayHostCatalog && (() => mobileRelayHostCatalog.disposeProjectCatalogs()),
      // Phones filter pending VM checkouts when they read; a change makes them read again.
      mobileRelayHostCatalog &&
        publishPendingVmCheckoutRepoChanges(pendingVmCheckouts, (repoId) =>
          this.runtime.notifyWorktreesChangedForRemoteClients(repoId)
        )
    ].filter((fn): fn is () => void => Boolean(fn))
    this.detachRelayHostsChanges = detachers.length
      ? () => detachers.forEach((detach) => detach())
      : null
    this.runtime.setPairedWorkspaceContextSource(this.mobileRelayHostCatalog)
    return this.mobileRelayHostCatalog
  }

  assertRunning(): void {
    if (this.listenerShutdown.signal.aborted || isHostShuttingDown()) {
      throw new Error('Runtime RPC server is stopping')
    }
  }

  get pairingAllowed(): boolean {
    return !this.listenerShutdown.signal.aborted && !isHostShuttingDown() && !isHostQuitPending()
  }

  assertPairingAllowed(): void {
    if (!this.pairingAllowed) {
      throw new Error('Runtime RPC server is stopping')
    }
  }

  async start(prepare: () => Promise<void>): Promise<boolean> {
    if (this.activeTransports.length > 0) {
      return false
    }

    const transportMeta = createRuntimeTransportMetadata(
      this.userDataPath,
      this.pid,
      this.platform,
      this.runtime.getRuntimeId()
    )

    // Verify a relocated dir's owner before anything lists or unlinks inside it.
    if (transportMeta.kind === 'unix') {
      ensureDaemonSocketDir(transportMeta.endpoint)
    }

    // Sweep sockets orphaned by SIGKILL/OOM; Windows pipes leave no files.
    if (this.platform !== 'win32') {
      for (const dir of runtimeSocketDirs(this.userDataPath)) {
        if (
          dir === this.userDataPath ||
          ((await stat(dir).then(
            () => true,
            () => false
          )) &&
            daemonSocketDirIsTrusted(join(dir, basename(transportMeta.endpoint))))
        ) {
          sweepOrphanedRuntimeSockets(dir, this.pid)
        }
      }
    }

    const socketTransport = new UnixSocketTransport({
      endpoint: transportMeta.endpoint,
      kind: transportMeta.kind as 'unix' | 'named-pipe',
      keepaliveIntervalMs: this.keepaliveIntervalMs,
      allowStreaming: isBrowserEngineSidecarLaunch()
    })

    // Always reply on unexpected throws so clients and dispatch controllers cannot be stranded.
    socketTransport.onMessage((msg, reply, context) =>
      this.dispatchUnixMessage(msg, reply, context)
    )

    await socketTransport.start()

    this.activeTransports.push(socketTransport)
    this.transports.push(transportMeta)
    try {
      await prepare()
      this.assertRunning()
      if (!this.candidateFenced) {
        await this.claimMetadata()
      }
    } catch (error) {
      await this.stop().catch(() => {})
      throw error
    }
    this.watchMetadataOwnership()
    return true
  }

  async claimMetadata(): Promise<void> {
    const { signal } = this.listenerShutdown
    if (!this.activeTransports.length) {
      throw new Error('Cannot publish discovery without a listener')
    }
    await retryMetadataLock(async (retry) => {
      if (
        (retry || this.candidateFenced) &&
        this.keypair &&
        this.transports.some((t) => t.kind === 'websocket') &&
        !(await matchesStoredE2EEKeypair(this.userDataPath, this.keypair))
      ) {
        throw new Error('E2EE identity changed before discovery publication')
      }
      signal.throwIfAborted()
      this.assertPairingAllowed()
      this.writeMetadata()
    })
  }

  publishTransportChange(): void {
    if (!this.metadataOwnershipWatch || !this.metadataDirty) {
      return
    }
    // Skip contention with a known sibling. The writer rechecks this owner under the lock.
    const current = readRuntimeMetadata(this.userDataPath)
    if (current?.pid === this.pid && current.runtimeId === this.runtime.getRuntimeId()) {
      this.writeMetadata(current)
    } else {
      this.metadataDirty = false
    }
  }

  async stop(): Promise<void> {
    const transports = this.activeTransports.splice(0)
    this.transports.length = 0
    this.metadataOwnershipWatch?.stop()
    this.metadataOwnershipWatch = null
    this.metadataDirty = false
    this.attachRelayHosts(null)
    this.descriptor = undefined
    publishHostDescriptor(this.runtime.getRuntimeId(), null)
    const stopResults = await Promise.allSettled(
      transports.map(async (transport) => transport.stop())
    )
    const failedStop = stopResults.find((result) => result.status === 'rejected')
    if (failedStop?.status === 'rejected') {
      throw failedStop.reason
    }
    // Shared userData may describe another live runtime; do not erase its metadata.
  }
}

export function ensureServerIdentity(userDataPath: string): void {
  logHostIdentityOutcome(ensureHostInstanceIdentity(userDataPath))
}

export async function prepareWebSocketBinding(port: number, args: ServeNetworkSourceGuardArgs) {
  const [{ createServeNetworkSourceGuard }, ports] = await Promise.all([
    import('./serve-network-source-policy'),
    import('../transports/websocket/ws-fallback-port-store')
  ])
  return {
    sourceGuard: createServeNetworkSourceGuard(args),
    fallbackPort: port === 0 ? undefined : ports.readWsFallbackPort(args.userDataPath),
    record(transport: WebSocketTransport) {
      if (port !== 0 && transport.resolvedPort !== port) {
        ports.writeWsFallbackPort(args.userDataPath, transport.resolvedPort)
      } else if (transport.persistedFallbackFailed) {
        ports.clearWsFallbackPort(args.userDataPath)
      }
    }
  }
}

function logHostIdentityOutcome(outcome: HostIdentityOutcome): void {
  if (outcome.kind === 'kept') {
    console.error(
      '[runtime] Could not apply ORCA_INSTANCE_ID; serving the existing pairing identity unchanged. Orca retries on the next start.',
      outcome.error
    )
  } else if (outcome.kind === 'rotated' && outcome.reason === 'instance_changed') {
    // Loud on purpose: a value that changes on every start would un-pair clients each time.
    console.error(
      '[runtime] ORCA_INSTANCE_ID differs from the value recorded with this pairing identity, so Orca created a new identity and removed all paired devices. Clients must pair with this host again. If this host was not copied, set ORCA_INSTANCE_ID to a value that stays the same across restarts.'
    )
  } else if (outcome.kind === 'rotated') {
    console.error(
      '[runtime] Finished an interrupted pairing identity rotation. Clients must pair with this host again.'
    )
  }
}
