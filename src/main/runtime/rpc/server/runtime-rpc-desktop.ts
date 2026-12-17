import type { MobileDesktopRelayHosts } from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { OrcaRuntimeRpcServer } from './runtime-rpc'
import { hasBotShares, needsDesktopPairing } from './runtime-rpc-desktop-demand'
import { RuntimeRpcLocalServer } from './runtime-rpc-lifecycle'
import type { OrcaRuntimeRpcServerOptions } from './runtime-rpc-pairing-types'

type Configure = (server: OrcaRuntimeRpcServer) => void

/** The desktop always serves local CLI calls. Pairing attaches to that same live session. */
export class DesktopRuntimeRpcServer {
  private readonly local: RuntimeRpcLocalServer
  private readonly started = Promise.withResolvers<void>()
  private startup?: Promise<void>
  private loading?: Promise<OrcaRuntimeRpcServer>
  private server?: OrcaRuntimeRpcServer
  private stopping = false
  private readyForPairing = false
  private readonly ready: Configure[] = []
  private readonly stopWatchingBots: () => void

  constructor(
    private readonly options: OrcaRuntimeRpcServerOptions,
    private readonly hosts: MobileDesktopRelayHosts | null,
    private readonly configure: Configure
  ) {
    this.local = new RuntimeRpcLocalServer(options)
    this.local.attachRelayHosts(hosts)
    this.local.pairingAdmin = async () => (await this.pairing()).ownerPairingAdmin()
    const { runtime } = options
    runtime.setAgentSenderPeerKey(() => this.publicKey())
    runtime.botShareDevices = {
      getE2EEPublicKey: () => this.publicKey(),
      isOwnerDevice: (id) => this.server?.isOwnerDevice(id) ?? false,
      teammateOfDevice: (id) => this.server?.teammateOfDevice(id) ?? null,
      reachedAccounts: () => this.server?.reachedAccounts() ?? new Map(),
      mintBotShareOffer: async (ask) => (await this.pairing()).mintBotShareOffer(ask),
      revokeBotShareDevices: async (...args) =>
        (await this.pairing()).revokeBotShareDevices(...args),
      revokeBotSharePhone: async (...args) => (await this.pairing()).revokeBotSharePhone(...args),
      provisionBotSharePhone: async (...args) =>
        (await this.pairing()).provisionBotSharePhone(...args),
      deliverBotShareHeldMessage: async (delivery) =>
        (await this.pairing()).deliverBotShareHeldMessage(delivery)
    }
    this.stopWatchingBots = runtime.onBotsWritten(() => {
      if (!this.stopping && !this.loading && hasBotShares(options)) {
        void this.pairing().catch((error) => console.warn('[runtime] Share startup failed:', error))
      }
    })
  }

  private publicKey(): string | null {
    return this.server ? this.server.getE2EEPublicKey() : this.local.peerKey
  }

  get current(): OrcaRuntimeRpcServer | undefined {
    return this.server
  }

  whenPairingReady(callback: Configure): void {
    if (this.stopping) {
      return
    }
    if (this.readyForPairing && this.server) {
      callback(this.server)
    } else {
      this.ready.push(callback)
    }
  }

  start(): Promise<void> {
    this.assertRunning()
    this.startup ??= this.startLocalServer()
    this.started.resolve()
    return this.startup
  }

  private async startLocalServer(): Promise<void> {
    await this.local.start(async () => {
      if (await needsDesktopPairing(this.options)) {
        this.loading = this.load(true)
        await this.loading
      } else {
        await this.local.initializeLocalIdentity()
      }
    })
    if (this.server && !this.stopping) {
      this.notifyReady(this.server)
    }
  }

  async hasPairing(): Promise<boolean> {
    await this.started.promise
    await this.startup
    return this.loading !== undefined
  }

  async pairing(): Promise<OrcaRuntimeRpcServer> {
    await this.started.promise
    await this.startup
    this.assertRunning()
    this.loading ??= this.load(false).catch((error) => {
      if (!this.server) {
        this.loading = undefined
      }
      throw error
    })
    const server = await this.loading
    this.assertRunning()
    return server
  }

  private async load(atStartup: boolean): Promise<OrcaRuntimeRpcServer> {
    this.assertRunning()
    const { OrcaRuntimeRpcServer } = await import('./runtime-rpc')
    this.assertRunning()
    const server = new OrcaRuntimeRpcServer(this.options, this.local)
    this.server = server
    this.stopWatchingBots()
    server.setMobileDesktopRelayHosts(this.hosts)
    this.configure(server)
    await server.startWebSocket()
    this.assertRunning()
    // On startup the local server publishes both endpoints before relay and push start.
    if (atStartup) {
      return server
    }
    if (server.getWebSocketEndpoint()) {
      try {
        this.local.writeMetadata()
      } catch (error) {
        console.error('[runtime] Failed to publish WebSocket endpoint:', error)
      }
    }
    this.notifyReady(server)
    return server
  }

  private notifyReady(server: OrcaRuntimeRpcServer): void {
    this.readyForPairing = true
    for (const callback of this.ready.splice(0)) {
      callback(server)
    }
  }

  private assertRunning(): void {
    if (this.stopping) {
      throw new Error('Runtime RPC server is stopping')
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.stopWatchingBots()
    this.started.resolve()
    if (!this.readyForPairing) {
      await Promise.allSettled([this.startup, this.loading])
    }
    await (this.server ?? this.local).stop()
  }
}
