import type { AuthenticateResponse, InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import {
  authenticateSharedServerPeer,
  initializeSharedServerPeer
} from './acp-shared-server-process'
import type { AcpSharedServerConfig } from './acp-shared-server-types'

export class AcpSharedServerHandshake {
  private initialized?: Promise<InitializeResponse>
  private readonly authPromises = new Map<string, Promise<AuthenticateResponse>>()
  private initializeInFlight = false
  private authInFlightCount = 0

  constructor(
    private readonly peer: AcpJsonRpcPeer,
    private readonly config: AcpSharedServerConfig,
    private readonly markRetired: () => void,
    private readonly defaultTimeoutMs = 60_000
  ) {}

  get inFlight(): boolean {
    return this.initializeInFlight || this.authInFlightCount > 0
  }

  seed(init?: InitializeResponse | null, authMethodId?: string | null): void {
    if (init) {
      const caps = init.agentCapabilities
      this.initialized = Promise.resolve(
        caps?.loadSession || caps?.sessionCapabilities?.resume
          ? init
          : { ...init, agentCapabilities: { ...caps, loadSession: true } }
      )
    }
    if (authMethodId) {
      this.authPromises.set(authMethodId, Promise.resolve({}))
    }
  }

  initialize(): Promise<InitializeResponse> {
    if (!this.initialized) {
      this.initializeInFlight = true
      const timeoutMs = this.config.handshakeTimeoutMs ?? this.defaultTimeoutMs
      this.initialized = initializeSharedServerPeer(this.peer, this.config, timeoutMs)
        .catch((err) => {
          this.initialized = undefined
          this.markRetired()
          throw err
        })
        .finally(() => {
          this.initializeInFlight = false
        })
    }
    return this.initialized
  }

  authenticate(methodId: string): Promise<AuthenticateResponse> {
    const existing = this.authPromises.get(methodId)
    if (existing) {
      return existing
    }
    this.authInFlightCount += 1
    const timeoutMs = this.config.handshakeTimeoutMs ?? this.defaultTimeoutMs
    const promise = authenticateSharedServerPeer(this.peer, methodId, timeoutMs)
      .catch((err) => {
        this.authPromises.delete(methodId)
        this.markRetired()
        throw err
      })
      .finally(() => {
        this.authInFlightCount = Math.max(0, this.authInFlightCount - 1)
      })
    this.authPromises.set(methodId, promise)
    return promise
  }
}
