import { isHostShuttingDown, pendingHostQuitVeto } from '../../../startup/quit/host-shutdown-state'
import type { MobileDesktopRelayHosts } from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { OrcaRuntimeRpcServer } from './runtime-rpc'
import {
  hasBotShares,
  hasExplicitListener,
  needsDesktopPairing
} from './runtime-rpc-desktop-demand'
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
  private localReady = false
  private demanded = false
  private resuming?: Promise<void>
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
    runtime.setAgentSenderPeerKey(() => this.local.peerKey)
    runtime.botShareDevices = {
      getE2EEPublicKey: () => this.local.peerKey,
      isOwnerDevice: (id) => this.current?.isOwnerDevice(id) ?? false,
      teammateOfDevice: (id) => this.current?.teammateOfDevice(id) ?? null,
      reachedAccounts: () => this.current?.reachedAccounts() ?? new Map(),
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

  private get stopping(): boolean {
    return this.local.listenerShutdown.signal.aborted
  }

  get current(): OrcaRuntimeRpcServer | undefined {
    return this.localReady ? this.server : undefined
  }

  whenPairingReady(callback: Configure): void {
    if (this.stopping || isHostShuttingDown()) {
      return
    }
    this.ready.push(callback)
    this.notifyReady()
  }

  start(): Promise<void> {
    this.local.assertRunning()
    this.startup ??= this.startLocalServer().catch(async (error) => {
      const server = this.server
      this.server = undefined
      this.localReady = false
      try {
        await server?.stop({ keepLocal: true })
      } finally {
        this.startup = undefined
      }
      // A veto retries startup. An interrupted launch needs no CLI failure dialog.
      if (this.stopping || !this.deferUntilVeto() || hasExplicitListener(this.options)) {
        throw error
      }
    })
    this.started.resolve()
    return this.startup
  }

  private async startLocalServer(): Promise<void> {
    this.local.attachRelayHosts(this.hosts)
    await this.local.start(async () => {
      if (await needsDesktopPairing(this.options)) {
        try {
          await this.ensurePairing()
          return
        } catch (error) {
          this.assertPairingAllowed()
          if (hasExplicitListener(this.options)) {
            throw error
          }
          console.warn('[runtime] Pairing recovery deferred:', error)
        }
      }
      await this.local.initializeLocalIdentity()
    })
    this.localReady = true
    this.server?.activateDeviceRegistry()
    this.notifyReady()
  }

  async hasPairing(): Promise<boolean> {
    await this.started.promise
    await this.startup
    return this.demanded
  }

  async pairing(): Promise<OrcaRuntimeRpcServer> {
    await this.started.promise
    await this.start()
    const server = await this.ensurePairing()
    this.assertPairingAllowed()
    return server
  }

  private async ensurePairing(): Promise<OrcaRuntimeRpcServer> {
    this.demanded = true
    this.assertPairingAllowed()
    if (this.server) {
      const server = this.server
      await server.ensurePairingListener()
      return server
    }
    this.loading ??= this.load().finally(() => {
      this.loading = undefined
    })
    return this.loading
  }

  private async load(): Promise<OrcaRuntimeRpcServer> {
    const { OrcaRuntimeRpcServer } = await import('./runtime-rpc')
    this.assertPairingAllowed()
    const server = new OrcaRuntimeRpcServer(this.options, this.local)
    try {
      server.setMobileDesktopRelayHosts(this.hosts)
      this.configure(server)
      const failure = await server.startWebSocket(() => this.assertPairingAllowed())
      this.assertPairingAllowed()
      if (failure) {
        // Return this request's unavailable reason without caching it for the next demand.
        return server
      }
      this.server = server
    } finally {
      if (!this.server) {
        await server.stop({ keepLocal: true })
      }
    }
    // Startup publishes both endpoints together before relay and push start.
    if (!this.localReady) {
      return server
    }
    if (server.getWebSocketEndpoint()) {
      server.refreshMetadata()
    }
    server.activateDeviceRegistry()
    this.notifyReady()
    return server
  }

  private notifyReady(): void {
    if (!this.localReady || !this.server || this.stopping || isHostShuttingDown()) {
      return
    }
    this.stopWatchingBots()
    while (this.ready.length) {
      if (this.stopping || isHostShuttingDown() || this.deferUntilVeto()) {
        return
      }
      const report = (error: unknown) =>
        console.error('[runtime] Pairing readiness observer failed:', error)
      try {
        void Promise.resolve(this.ready.shift()!(this.server)).catch(report)
      } catch (error) {
        report(error)
      }
    }
  }

  private deferUntilVeto(): boolean {
    const veto = pendingHostQuitVeto()
    if (!veto) {
      return false
    }
    if (this.resuming !== veto) {
      this.resuming = veto
      void veto.then(async () => {
        await Promise.allSettled([this.startup, this.loading])
        if (this.stopping || isHostShuttingDown()) {
          return
        }
        if (!this.localReady) {
          await this.start().catch((error) => console.warn('[runtime] RPC resume failed:', error))
        } else if (this.server) {
          this.notifyReady()
        } else if (this.demanded) {
          await this.pairing().catch((error) =>
            console.warn('[runtime] Pairing resume failed:', error)
          )
        }
      })
    }
    return true
  }

  assertPairingAllowed(): void {
    this.local.assertRunning()
    if (this.deferUntilVeto()) {
      throw new Error('Runtime RPC server is stopping')
    }
  }

  async stop(): Promise<void> {
    this.local.listenerShutdown.abort(new Error('Runtime RPC server is stopping'))
    this.stopWatchingBots()
    this.started.resolve()
    if (!this.localReady || this.loading) {
      await Promise.allSettled([this.startup, this.loading])
    }
    const server = this.server
    this.server = undefined
    await (server ?? this.local).stop()
  }
}
