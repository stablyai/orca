import type { BrowserNetworkTunnelOpen } from '../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { PairedRuntimeTunnelSubscribe } from '../../browser/network/execution-routes/paired-runtime-browser-network-transport'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { PairedRuntimeBrowserNetworkTransport } from '../../browser/network/execution-routes/paired-runtime-browser-network-transport'
import type { BrowserNetworkTunnelClient } from '../../browser/network/tunnels/browser-network-tunnel-client'
import type { BrowserNetworkTunnelDuplex } from '../../browser/network/tunnels/browser-network-tunnel-duplex'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import { PHONE_RELAY_OPEN_BUDGET_MS } from '../../../shared/remote-runtime/recipe-vm-wake'
import {
  BrowserNetworkTunnelOutboundMemoryBudgetRegistry,
  type BrowserNetworkTunnelOutboundMemoryLease
} from '../../browser/network/tunnels/browser-network-tunnel-outbound-memory-budget'

const ATTACH_TIMEOUT_MS = 15_000
// A relayed host's machine may spend its whole open budget waking the host before it attaches.
const RELAYED_WAKE_ATTACH_TIMEOUT_MS = PHONE_RELAY_OPEN_BUDGET_MS + 5_000

/** How a server's forward tunnel is dialed: on its own socket, unless `subscribe` routes it (a
 *  relayed WSL host's, on its paired machine's relay). */
export type PairedPortForwardDial = {
  connection: PairedRuntimeConnection
  subscribe?: PairedRuntimeTunnelSubscribe
  /** Why a host that bounds nothing it is sent is refused, when the tunnel shares a socket. */
  connectionWindowRefusal?: string
}
/** `wake`: a person's act dials it, which may wake a host Orca stopped idle; every other dial may not. */
export type PairedPortForwardDialOptions = { wake: boolean }
const outboundMemoryBudgets = new BrowserNetworkTunnelOutboundMemoryBudgetRegistry()

/** One paired server's forward tunnel: dialed on the first connection, redialed after it drops. */
export class PairedPortForwardTunnel {
  private transport: PairedRuntimeBrowserNetworkTransport | null = null
  private connecting: Promise<BrowserNetworkTunnelClient> | null = null
  private connectingWakes = false
  private outboundMemory: BrowserNetworkTunnelOutboundMemoryLease | null = null
  // Advanced by every reset, so a startup that began before one never claims the tunnel.
  private generation = 0
  private disposed = false

  constructor(
    readonly environmentId: string,
    /** The server these forwards were made for; a re-pair to another machine is never dialed. */
    readonly hostKeyFingerprint: string,
    private readonly resolveDial: (
      options: PairedPortForwardDialOptions
    ) => Promise<PairedPortForwardDial>
  ) {}

  isDisposed(): boolean {
    return this.disposed
  }

  /** Attaches the underlying network.portForward tunnel, or returns at once when already live. */
  async ensureConnected(options: PairedPortForwardDialOptions = { wake: false }): Promise<void> {
    await this.connect(options)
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

  // A local connection's dial is never a person's act: it may come from anything on this computer.
  private connect(
    options: PairedPortForwardDialOptions = { wake: false }
  ): Promise<BrowserNetworkTunnelClient> {
    if (this.disposed) {
      return Promise.reject(new Error('Port forward tunnel closed'))
    }
    const tunnel = this.transport?.tunnel
    if (tunnel) {
      return Promise.resolve(tunnel)
    }
    if (this.connecting && options.wake && !this.connectingWakes) {
      // A person's dial never takes a passive dial's refusal (it refuses rather than wake an idle
      // host): once that one fails, this dials again, waking.
      return this.connecting.catch(() => this.connect(options))
    }
    if (!this.connecting) {
      const connecting = this.startTransport(options)
      this.connecting = connecting
      this.connectingWakes = options.wake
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

  private async startTransport(
    options: PairedPortForwardDialOptions
  ): Promise<BrowserNetworkTunnelClient> {
    const generation = this.generation
    const { connection, subscribe, connectionWindowRefusal } = await this.resolveDial(options)
    if (this.disposed || this.generation !== generation) {
      throw new Error('Port forward tunnel was reset during startup')
    }
    if (runtimeHostKeyFingerprint(connection.hostPublicKeyB64) !== this.hostKeyFingerprint) {
      throw new Error('This server was paired with another machine since its ports were forwarded.')
    }
    this.outboundMemory ??= outboundMemoryBudgets.acquire(this.environmentId)
    if (!this.outboundMemory) {
      throw new Error('Port forward outbound memory admission failed')
    }
    const transport = new PairedRuntimeBrowserNetworkTransport({
      connection,
      subscribe,
      connectionWindowRefusal,
      attach: {
        method: 'network.portForward',
        params: {},
        clientCapabilities: [NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY]
      },
      timeoutMs: options.wake && subscribe ? RELAYED_WAKE_ATTACH_TIMEOUT_MS : ATTACH_TIMEOUT_MS,
      outboundMemory: this.outboundMemory,
      // Each attach is its own stream (a socket, or a relay channel that ends with it), so frames
      // from an earlier tunnel never reach this one.
      minimumTunnelGeneration: 0,
      onReady: () => {},
      onFailure: (failed) => {
        if (this.transport === failed) {
          this.transport = null
        }
      }
    })
    this.transport = transport
    const tunnel = await transport.start()
    if (this.disposed || this.transport !== transport || this.generation !== generation) {
      transport.close(new Error('Port forward tunnel superseded'))
      throw new Error('Port forward tunnel closed during startup')
    }
    return tunnel
  }
}
