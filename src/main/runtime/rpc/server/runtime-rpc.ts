// Why: the single security boundary for the bundled CLI — auth-token enforcement, metadata publication, transport orchestration.
import { RuntimeRpcMobilePairing } from './runtime-rpc-mobile-pairing'
import type { RuntimeRpcLocalServer } from './runtime-rpc-lifecycle'
import type { OrcaRuntimeRpcServerOptions } from './runtime-rpc-pairing-types'
import { peerViewEnded } from '../../../bots/team-share/teammate-peer-view-request'
import { onTeamSharingSwitched } from '../../../bots/team-share/team-sharing-switch'
import {
  ORCAD_IDLE_STOP_CLOSE_CODE,
  ORCAD_STOPPING_CLOSE_CODE,
  ORCAD_STOPPING_CLOSE_REASON,
  ORCAD_IDLE_STOP_CLOSE_REASON
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'

export type RuntimeRpcClientActivity = {
  openConnections: number
  requestsInFlight: number
  lastRequestAt: number
}

export class OrcaRuntimeRpcServer extends RuntimeRpcMobilePairing {
  private stopWatchingShares: () => void
  private opening?: Promise<void>

  constructor(options: OrcaRuntimeRpcServerOptions, local?: RuntimeRpcLocalServer) {
    super(options, local)
    if (!local) {
      this.local.pairingAdmin = () => this.ownerPairingAdmin()
      this.runtime.botShareDevices = this
    }
    this.stopWatchingShares = this.watchShares()
  }

  override async start(): Promise<void> {
    if (this.stopping) {
      this.local.listenerShutdown = new AbortController()
      if (this.local.keypair === null) {
        this.local.keypair = undefined
      }
      this.stopping = false
      this.stopWatchingShares = this.watchShares()
    }
    try {
      await super.start()
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  private watchShares(): () => void {
    // A teammate's view of another's workspace ends with that share, as the owner's view does.
    const stopWatchingBots = this.runtime.onBotsWritten(() => {
      const bots = this.runtime.bots.list()
      this.mobileSocketWiring?.closeSockets((socket) => peerViewEnded(socket.device, bots))
    })
    // Sharing off: every teammate's socket closes at once; their devices stay stored for when it's back.
    const stopFollowingSharing = onTeamSharingSwitched((on) => {
      if (on) {
        void this.phoneCredentialOutbox.drain()
      } else {
        this.phoneCredentialOutbox.stop()
        this.mobileSocketWiring?.closeSockets(
          (socket) =>
            socket.device.botShare !== undefined || socket.device.teammateView !== undefined
        )
      }
    })
    return () => {
      stopFollowingSharing()
      stopWatchingBots()
    }
  }

  /** Each bot's teammates with a share device on it: who already accepted its share. */
  reachedAccounts(): ReadonlyMap<string, ReadonlySet<string>> {
    const reached = new Map<string, Set<string>>()
    for (const device of this.getBotShareDevices()?.list() ?? []) {
      const accounts = reached.get(device.botId) ?? new Set<string>()
      reached.set(device.botId, accounts.add(device.accountId))
    }
    return reached
  }

  /** Why: test-only seam — runs one ownership check instead of waiting out the poll interval. */
  checkRuntimeMetadataOwnership(): Promise<void> {
    return this.local.metadataOwnershipWatch?.check() ?? Promise.resolve()
  }

  /** What a host's idle exit reads to know whether any client is still using this server. */
  readClientActivity(): RuntimeRpcClientActivity {
    return {
      // Passive watchers (keep-awake on a WSL host) must not hold the server and its distro up.
      openConnections: this.mobileSocketWiring?.idleBlockingConnectionCount ?? 0,
      requestsInFlight: this.local.clientRequestsInFlight,
      lastRequestAt: this.local.lastClientRequestAt
    }
  }

  /** Opens a committed update candidate to clients and lets them discover it. */
  async openCommittedAdmission(): Promise<void> {
    if (!this.local.candidateFenced) {
      return
    }
    this.opening ??= this.local
      .claimMetadata()
      .then(() => {
        this.local.candidateFenced = false
        this.local.watchMetadataOwnership()
        this.activateDeviceRegistry()
      })
      .finally(() => {
        this.opening = undefined
      })
    await this.opening
  }

  /** Refuses every later message undispatched; 4410 promises nothing unanswered ran, else 1012. */
  fenceForIdleStop(): void {
    this.local.idleStopFenced = true
    const clean = this.local.clientRequestsInFlight === 0
    this.mobileSocketWiring?.closeAllConnections(
      clean ? ORCAD_IDLE_STOP_CLOSE_CODE : ORCAD_STOPPING_CLOSE_CODE,
      clean ? ORCAD_IDLE_STOP_CLOSE_REASON : ORCAD_STOPPING_CLOSE_REASON
    )
  }

  async stop({ keepLocal = false } = {}): Promise<void> {
    this.mobilePairingOfferGeneration += 1
    this.mobileRelayPairingOfferInFlight = null
    this.mobileRelayPairingOfferQueue = Promise.resolve()
    this.registryActive = false
    this.deviceRegistry?.setOnPairedDevicesChanged(null)
    this.stopWatchingShares()
    this.mobileDesktopRelay?.dispose()
    this.mobileDesktopRelay = null
    // Fence new exposure and await pending rebind before snapshotting transports, or late wide listeners can leak into cleared arrays (STA-2370).
    this.stopping = true
    if (!keepLocal) {
      this.local.listenerShutdown.abort()
    }
    const pendingExposure = this.local.networkExposurePromise
    if (pendingExposure) {
      await pendingExposure.catch(() => {
        // Failed widening already logged/recovered; await only its transport-array mutations.
      })
    }
    this.phoneCredentialOutbox.stop()
    this.mobileSocketWiring?.dispose()
    this.mobileSocketWiring = null
    this.detachWebSocketWiring = null
    try {
      if (keepLocal) {
        const index = this.transports.findIndex((transport) => transport.kind === 'websocket')
        if (index !== -1) {
          this.transports.splice(index, 1)
          await this.local.activeTransports.splice(index, 1)[0]?.stop()
        }
      } else {
        await this.local.stop()
      }
    } finally {
      // Relay input is fenced before quit; direct auth may still update lastSeen while transports close.
      this.deviceRegistry?.flushPendingLastSeen()
      this.deviceRegistry = null
      this.wsBoundHost = null
      this.lastBinding = undefined
      this.local.revalidateWebSocket = undefined
      this.webSocketSourceGuard = null
      this.botShareDevices = null
      this.e2eeKeypair = null
      this.hostDescriptor = null
      // Direct sockets have closed; relay sockets may still close later, so close() also records who is attached.
      this.clientConnectionLog?.close()
      this.clientConnectionLog = null
    }
  }
}
