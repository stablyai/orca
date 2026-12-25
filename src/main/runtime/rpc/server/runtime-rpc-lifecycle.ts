import { stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { RuntimeTransportMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import type { BotSharePhoneCredentialOutbox } from '../../../bots/team-share/bot-share-phone-credentials'
import {
  daemonSocketDirIsTrusted,
  ensureDaemonSocketDir
} from '../../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { loadHostDescriptor } from '../../hosts/platform-probe/host-descriptor'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { isBrowserEngineSidecarLaunch } from '../callers/browser-engine-sidecar-launch'
import type { RpcTransport } from '../transport'
import { PinnedPortUnavailableError } from '../transports/websocket/ws-transport'
import type { ClientSockets } from './client-sockets'
import type { LiveTransports } from './live-transports'
import type { LocalRpcRequests } from './local-rpc-requests'
import type { PairedServerRelay } from './paired-server-relay'
import type { HostPairingIdentity } from './pairing/host-pairing-identity'
import type { RuntimeMetadataPublication } from './runtime-metadata-publication'
import {
  createRuntimeTransportMetadata,
  runtimeSocketDirs,
  sweepOrphanedRuntimeSockets
} from './runtime-rpc-socket-metadata'
import { startRuntimeSocketTransport } from './runtime-rpc-socket-start'
import type { SharingCutoff } from './sharing-cutoff'
import type { WebSocketListener } from './websocket-listener'

type RuntimeRpcLifecycleOptions = {
  userDataPath: string
  pid: number
  platform: NodeJS.Platform
  enableWebSocket: boolean
  keepaliveIntervalMs: number
}

type RuntimeRpcLifecycleHost = {
  runtime: Pick<OrcaRuntimeService, 'getRuntimeId' | 'notifyBotShareHostKeyReady'>
  localRequests: Pick<LocalRpcRequests, 'receive'>
  identity: Pick<
    HostPairingIdentity,
    'deviceRegistry' | 'load' | 'publishDescriptor' | 'withdrawDescriptor'
  >
  listener: Pick<
    WebSocketListener,
    | 'start'
    | 'rememberStartedPort'
    | 'fenceExposure'
    | 'forgetSocketAttachment'
    | 'usesDesktopSetting'
  >
  sockets: Pick<ClientSockets, 'dispose' | 'closeLog'>
  transports: Pick<LiveTransports, 'isServing' | 'serve' | 'release'>
  metadata: Pick<RuntimeMetadataPublication, 'write' | 'watchOwnership' | 'stopWatching'>
  phoneCredentials: Pick<BotSharePhoneCredentialOutbox, 'drain' | 'stop'>
  serverRelay: Pick<PairedServerRelay, 'queuePhonesChanged' | 'detach'>
  sharingCutoff: Pick<SharingCutoff, 'stopFollowing'>
}

/** The order the server opens its listeners in, and closes them. */
export class RuntimeRpcLifecycle {
  constructor(
    private readonly options: RuntimeRpcLifecycleOptions,
    private readonly host: RuntimeRpcLifecycleHost
  ) {}

  async start(): Promise<void> {
    const { host, options } = this
    if (host.transports.isServing) {
      return
    }

    const transportMeta = createRuntimeTransportMetadata(
      options.userDataPath,
      options.pid,
      options.platform,
      host.runtime.getRuntimeId()
    )

    // Verify a relocated dir's owner before anything lists or unlinks inside it.
    if (transportMeta.kind === 'unix') {
      ensureDaemonSocketDir(transportMeta.endpoint)
    }
    await this.sweepOrphanedSockets(transportMeta.endpoint)

    // Always reply on unexpected throws so clients and dispatch controllers cannot be stranded.
    const { transport: socketTransport, endpoint } = await startRuntimeSocketTransport(
      {
        endpoint: transportMeta.endpoint,
        kind: transportMeta.kind as 'unix' | 'named-pipe',
        keepaliveIntervalMs: options.keepaliveIntervalMs,
        allowStreaming: isBrowserEngineSidecarLaunch()
      },
      host.localRequests.receive
    )

    const activeTransports: RpcTransport[] = [socketTransport]
    const transportsMeta: RuntimeTransportMetadata[] = [{ ...transportMeta, endpoint }]

    // Per-device tokens/E2EE avoid React Native's inability to pin self-signed TLS certificates.
    if (options.enableWebSocket) {
      // Flush deferred lastSeen before replacement registry reads disk.
      host.identity.deviceRegistry?.flushPendingLastSeen()
      const pairingIdentity = host.identity.load()
      if (pairingIdentity.ok) {
        // Servers that came into contact before the phone list was readable are checked now.
        host.serverRelay.queuePhonesChanged()
        // A connector that said hello before this (orca serve) says it again, now with hostKey.
        host.runtime.notifyBotShareHostKeyReady()
        // Phone credential removals a quit left queued go to Orca Cloud again.
        void host.phoneCredentials.drain()
        host.identity.publishDescriptor(await loadHostDescriptor(options.userDataPath))
        try {
          const { transport, endpoint } = await host.listener.start(pairingIdentity.deviceRegistry)
          host.listener.rememberStartedPort(transport)
          activeTransports.push(transport)
          transportsMeta.push({ kind: 'websocket', endpoint })
        } catch (error) {
          // WS is supplementary; keep Unix transport serving if it fails.
          console.error('[runtime] Failed to start WebSocket transport:', error)
          const pinnedPortTaken = error instanceof PinnedPortUnavailableError
          // A taken desktop pin only turns direct connections off: Relay still needs this wiring.
          if (!pinnedPortTaken || !host.listener.usesDesktopSetting) {
            host.sockets.dispose()
            if (pinnedPortTaken) {
              await socketTransport.stop().catch(() => {})
              throw error
            }
          }
        }
      }
    }

    // Set live endpoint/token before metadata publication.
    host.transports.serve(activeTransports, transportsMeta)

    try {
      host.metadata.write()
    } catch (error) {
      // Without metadata CLI cannot discover runtime; close transports rather than serve invisibly.
      host.transports.release()
      await Promise.all(activeTransports.map((t) => t.stop().catch(() => {}))).catch(() => {})
      throw error
    }

    host.metadata.watchOwnership()
  }

  async stop(): Promise<void> {
    const { host } = this
    host.sharingCutoff.stopFollowing()
    // Fence new exposure and await pending rebind before snapshotting transports, or late wide listeners can leak into cleared arrays (STA-2370).
    const pendingExposure = host.listener.fenceExposure()
    if (pendingExposure) {
      await pendingExposure.catch(() => {
        // Failed widening already logged/recovered; await only its transport-array mutations.
      })
    }
    const transports = host.transports.release()
    host.metadata.stopWatching()
    host.phoneCredentials.stop()
    host.identity.withdrawDescriptor()
    host.sockets.dispose()
    host.serverRelay.detach()
    host.listener.forgetSocketAttachment()
    const stopResults = await Promise.allSettled(
      transports.map(async (transport) => transport.stop())
    )
    // Relay input is fenced before quit; direct auth may still update lastSeen while transports close.
    host.identity.deviceRegistry?.flushPendingLastSeen()
    // Direct sockets have closed; relay sockets may still close later, so close() also records who is attached.
    host.sockets.closeLog()
    const failedStop = stopResults.find((result) => result.status === 'rejected')
    if (failedStop?.status === 'rejected') {
      throw failedStop.reason
    }
    // Shared userData may describe another live runtime; do not erase its metadata.
  }

  // Sweep sockets orphaned by SIGKILL/OOM; Windows pipes leave no files.
  private async sweepOrphanedSockets(endpoint: string): Promise<void> {
    const { userDataPath, pid, platform } = this.options
    if (platform === 'win32') {
      return
    }
    for (const dir of runtimeSocketDirs(userDataPath)) {
      if (
        dir === userDataPath ||
        ((await stat(dir).then(
          () => true,
          () => false
        )) &&
          daemonSocketDirIsTrusted(join(dir, basename(endpoint))))
      ) {
        sweepOrphanedRuntimeSockets(dir, pid)
      }
    }
  }
}
