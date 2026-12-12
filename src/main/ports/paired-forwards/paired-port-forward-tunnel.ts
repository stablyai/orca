import type { BrowserNetworkTunnelOpen } from '../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { MAX_ROUTES } from '../../../shared/remote-runtime/routes/route-preferences'
import { PairedRuntimeBrowserNetworkTransport } from '../../browser/network/execution-routes/paired-runtime-browser-network-transport'
import type { BrowserNetworkTunnelClient } from '../../browser/network/tunnels/browser-network-tunnel-client'
import type { BrowserNetworkTunnelDuplex } from '../../browser/network/tunnels/browser-network-tunnel-duplex'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import {
  BrowserNetworkTunnelOutboundMemoryBudgetRegistry,
  type BrowserNetworkTunnelOutboundMemoryLease
} from '../../browser/network/tunnels/browser-network-tunnel-outbound-memory-budget'

const ATTACH_TIMEOUT_MS = 15_000
const outboundMemoryBudgets = new BrowserNetworkTunnelOutboundMemoryBudgetRegistry()

/** One paired server's forward tunnel: dialed on the first connection, redialed after it drops. */
export class PairedPortForwardTunnel {
  private transport: PairedRuntimeBrowserNetworkTransport | null = null
  private connecting: Promise<BrowserNetworkTunnelClient> | null = null
  private outboundMemory: BrowserNetworkTunnelOutboundMemoryLease | null = null
  // Advanced by every reset, so a startup that began before one never claims the tunnel.
  private generation = 0
  private disposed = false
  private readonly failedEndpoints = new Set<string>()
  private selecting?: AbortController

  constructor(
    readonly environmentId: string,
    /** The server these forwards were made for; a re-pair to another machine is never dialed. */
    readonly hostKeyFingerprint: string,
    private readonly resolveConnection: () => Promise<PairedRuntimeConnection>
  ) {}

  isDisposed(): boolean {
    return this.disposed
  }

  /** Attaches the underlying network.portForward tunnel, or returns at once when already live. */
  async ensureConnected(): Promise<void> {
    await this.connect()
  }

  async open(target: BrowserNetworkTunnelOpen): Promise<BrowserNetworkTunnelDuplex> {
    let tunnel = await this.connect()
    if (tunnel.streamIdsExhausted) {
      this.reset(new Error('Port forward stream IDs exhausted'))
      tunnel = await this.connect()
    }
    return tunnel.open(target)
  }

  /** Drops the live tunnel; forwards keep listening and redial on their next connection. */
  reset(error = new Error('Port forward tunnel reset')): void {
    this.failedEndpoints.clear()
    this.selecting?.abort()
    this.selecting = undefined
    const transport = this.transport
    this.generation += 1
    this.transport = null
    this.connecting = null
    transport?.close(error)
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.reset(new Error('Port forward tunnel closed'))
    this.outboundMemory?.release()
    this.outboundMemory = null
  }

  private connect(): Promise<BrowserNetworkTunnelClient> {
    if (this.disposed) {
      return Promise.reject(new Error('Port forward tunnel closed'))
    }
    const tunnel = this.transport?.tunnel
    if (tunnel) {
      return Promise.resolve(tunnel)
    }
    if (!this.connecting) {
      const connecting = this.startTransport()
      this.connecting = connecting
      void connecting.then(
        () => this.forgetConnecting(connecting),
        () => this.forgetConnecting(connecting)
      )
    }
    return this.connecting
  }

  private forgetConnecting(connecting: Promise<BrowserNetworkTunnelClient>): void {
    if (this.connecting === connecting) {
      this.connecting = null
    }
  }

  private async startTransport(): Promise<BrowserNetworkTunnelClient> {
    const generation = this.generation
    const connection = await this.resolveConnection()
    if (this.disposed || this.generation !== generation) {
      throw new Error('Port forward tunnel was reset during startup')
    }
    if (runtimeHostKeyFingerprint(connection.hostPublicKeyB64) !== this.hostKeyFingerprint) {
      throw new Error('This server was paired with another machine since its ports were forwarded.')
    }
    const select = connection.directRoute?.independentEndpoint
    if (!select) {
      return this.attach(connection, generation)
    }
    // A route can drop between its status probe and attach. Retry only before opening a stream.
    const controller = new AbortController()
    const { signal } = controller
    this.selecting = controller
    const timer = setTimeout(
      () =>
        controller.abort(
          new RemoteRuntimeClientError('runtime_timeout', 'Port forward attach timed out.')
        ),
      ATTACH_TIMEOUT_MS
    )
    try {
      const attempted = new Set<string>()
      let failure: RemoteRuntimeClientError | undefined
      for (;;) {
        const endpoint = await select(signal, this.failedEndpoints)
        signal.throwIfAborted()
        if (failure && (attempted.has(endpoint) || attempted.size === MAX_ROUTES)) {
          throw failure
        }
        attempted.add(endpoint)
        try {
          return await this.attach(
            { ...connection, endpoint, directRoute: undefined },
            generation,
            signal
          )
        } catch (error) {
          if (
            signal.aborted ||
            !(error instanceof RemoteRuntimeClientError) ||
            (error.code !== 'remote_runtime_unavailable' &&
              error.code !== 'runtime_timeout' &&
              error.pairingStage !== 'host-identity')
          ) {
            throw error
          }
          failure = error
        }
      }
    } finally {
      clearTimeout(timer)
      if (this.selecting === controller) {
        this.selecting = undefined
      }
    }
  }

  private rememberFailure(endpoint: string): void {
    this.failedEndpoints.delete(endpoint)
    if (this.failedEndpoints.size >= MAX_ROUTES) {
      this.failedEndpoints.clear()
    }
    this.failedEndpoints.add(endpoint)
  }

  private async attach(
    connection: PairedRuntimeConnection,
    generation: number,
    signal?: AbortSignal
  ): Promise<BrowserNetworkTunnelClient> {
    if (this.disposed || this.generation !== generation) {
      throw new Error('Port forward tunnel was reset during startup')
    }
    this.outboundMemory ??= outboundMemoryBudgets.acquire(this.environmentId)
    if (!this.outboundMemory) {
      throw new Error('Port forward outbound memory admission failed')
    }
    const { endpoint } = connection
    const transport = new PairedRuntimeBrowserNetworkTransport({
      connection,
      subscription: { signal },
      attach: {
        method: 'network.portForward',
        params: {},
        clientCapabilities: [NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY]
      },
      timeoutMs: ATTACH_TIMEOUT_MS,
      outboundMemory: this.outboundMemory,
      // Each attach is its own socket, so frames from an earlier tunnel never reach this one.
      minimumTunnelGeneration: 0,
      onReady: (ready) => {
        if (this.transport === ready) {
          this.failedEndpoints.clear()
        }
      },
      onFailure: (failed) => {
        if (this.transport === failed) {
          this.transport = null
          if (signal) {
            this.rememberFailure(endpoint)
          }
        }
      }
    })
    this.transport = transport
    const cancel = (): void => {
      if (this.transport === transport) {
        if (
          signal?.reason instanceof RemoteRuntimeClientError &&
          signal.reason.code === 'runtime_timeout'
        ) {
          this.rememberFailure(endpoint)
        }
        this.transport = null
        transport.close(signal?.reason instanceof Error ? signal.reason : undefined)
      }
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const tunnel = await transport.start()
      if (this.disposed || this.transport !== transport || this.generation !== generation) {
        transport.close(new Error('Port forward tunnel superseded'))
        throw new Error('Port forward tunnel closed during startup')
      }
      return tunnel
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }
}
