import { setProviderRelayRunPlacement } from '../../provider-relay/app-provider-relays'
import {
  launchProviderRelayFrontPin,
  refuseUnrelayedFront
} from '../../provider-relay/provider-relay-front-pins'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import type { AuthenticateResponse, InitializeResponse } from '../generated/acp-protocol.generated'
import {
  buildPooledSharedServerConfig,
  withSharedServerTempDirectory,
  type AcpSharedServerSpec
} from './acp-shared-server-key'
import { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import {
  authenticateSharedServerPeer,
  initializeSharedServerPeer
} from './acp-shared-server-process'
import { launchRelayedSharedServerProcess } from './acp-shared-server-relay'
import type {
  AcpSharedServerConfig,
  AcpSharedServerOpenInput,
  AcpUnprovenRelayOwner
} from './acp-shared-server-types'

export type AcpSharedServerPoolConfig = Pick<
  AcpSharedServerConfig,
  'handshakeTimeoutMs' | 'sessionCloseTimeoutMs' | 'spawnProcess'
> & { idleStopMs?: number; relayOwnership?: boolean }

export const antigravityRelayOwnershipEnabled = (agent: string): boolean =>
  agent === 'antigravity' &&
  Boolean(process.env.ORCA_E2E_USER_DATA_DIR) &&
  process.env.ORCA_E2E_AGY_RELAY_OWNERSHIP === '1'

export function checkSharedRelayFrontPin(
  relayOwnership: boolean | undefined,
  input: Pick<AcpSharedServerOpenInput, 'sessionId' | 'launch'>
): void {
  if (relayOwnership && input.sessionId) {
    const chat = { chatKey: input.sessionId }
    refuseUnrelayedFront(chat, launchProviderRelayFrontPin(chat, input.launch.env), null)
  }
}

export function attachSharedServerLease(
  server: AcpSharedServer,
  input: Pick<AcpSharedServerOpenInput, 'options' | 'sessionId'>
): AcpSharedServerLease {
  const lease = server.attachLease(input.options)
  if (input.sessionId && server.relayPlacement && lease.leaseId) {
    setProviderRelayRunPlacement(input.sessionId, {
      ...server.relayPlacement,
      workload: lease.leaseId
    })
  }
  return lease
}

export async function startAcpSharedServer(
  spec: AcpSharedServerSpec,
  input: AcpSharedServerOpenInput,
  config: AcpSharedServerPoolConfig,
  state: { waiters: number; retired: boolean },
  hooks: Pick<AcpSharedServerConfig, 'onFreed' | 'onRetired' | 'onStopping'> & {
    isClosed: () => boolean
    register: (server: AcpSharedServer) => void
    onUnproven?: (owner: AcpUnprovenRelayOwner) => void
  }
): Promise<AcpSharedServer | null> {
  const { isClosed, register, onUnproven, ...serverHooks } = hooks
  const assertActive = (): boolean => {
    if (isClosed() || state.waiters <= 0) {
      throw new AcpConnectionClosedError(
        isClosed() ? 'ACP shared server pool is closed' : 'ACP shared server open aborted'
      )
    }
    return !state.retired
  }
  const managedTemp = input.privateTempDirectory && !config.spawnProcess
  const relay =
    managedTemp && config.relayOwnership
      ? await launchRelayedSharedServerProcess({
          ...input,
          launch: spec.launch,
          accountKey: spec.accountKey,
          isCanceled: () => isClosed() || state.waiters <= 0 || state.retired,
          onUnproven
        })
      : null
  if (relay?.kind === 'canceled') {
    assertActive()
    return null
  }
  const relayed = relay?.kind === 'relayed' ? relay : null
  const temp =
    !relayed && managedTemp
      ? await withSharedServerTempDirectory(
          spec.launch,
          input.dataDirectory,
          input.agent,
          input.logger
        )
      : undefined
  let server: AcpSharedServer | undefined
  const cleanup = () =>
    server
      ? server.close().catch(() => false)
      : relayed
        ? relayed.managed.close().catch(() => null)
        : temp?.cleanupTemp().catch(() => undefined)
  try {
    if (!relayed && !assertActive()) {
      await cleanup()
      return null
    }
    server = new AcpSharedServer(
      { ...spec, launch: temp?.launch ?? spec.launch },
      {
        ...buildPooledSharedServerConfig(config, input, temp?.cleanupTemp, {
          ...serverHooks,
          ...(relayed && { managed: relayed.managed, relayPlacement: relayed.placement })
        }),
        ...(relayed ? { relay: relayed } : {})
      }
    )
    if (!relayed) {
      register(server)
    }
    input.launchGate?.retain(server)
    input.onServerSpawned?.(server)
    if (relayed) {
      relayed.adoptOwner()
      if (!assertActive()) {
        await cleanup()
        return null
      }
      register(server)
    }
    return server
  } catch (error) {
    await cleanup()
    throw error
  }
}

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
