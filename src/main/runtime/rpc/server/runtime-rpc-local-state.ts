import { randomBytes } from 'node:crypto'
import type { RuntimeTransportMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import {
  DEFAULT_LAZY_RPC_METHOD_GROUPS,
  EAGER_RPC_METHODS
} from '../methods/eager-rpc-method-registry'
import type { RpcTransport } from '../transport'
import { eraseRpcMethods, isStreamingMethod, type RpcResponse } from '../core'
import { errorResponse } from '../responses/rpc-response'
import {
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  RUNTIME_IDLE_STOPPED_MESSAGE
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'

import {
  type RuntimeMetadataOwnershipWatch,
  RUNTIME_METADATA_OWNERSHIP_POLL_MS
} from './runtime-metadata-ownership-watch'
import {
  AGENT_WAIT_LONG_POLL_CAP,
  ASK_LONG_POLL_SHARE,
  BROWSER_HOST_LONG_POLL_SHARE,
  KEEPALIVE_INTERVAL_MS,
  LONG_POLL_CAP,
  SPECIALIZED_LONG_POLL_SHARE
} from './runtime-rpc-long-poll'

import type { OrcaRuntimeRpcServerOptions } from './runtime-rpc-pairing-types'

export class RuntimeRpcLocalState {
  protected readonly runtime: OrcaRuntimeService
  readonly dispatcher: RpcDispatcher
  readonly streamingMethods: ReadonlySet<string>
  protected readonly userDataPath: string
  protected readonly pid: number
  protected readonly platform: NodeJS.Platform
  protected readonly authToken = randomBytes(24).toString('hex')
  protected readonly keepaliveIntervalMs: number
  protected readonly longPollCap: number
  protected readonly agentWaitLongPollCap: number
  protected readonly metadataOwnershipPollMs: number
  protected readonly askLongPollCap: number
  protected readonly browserHostLongPollCap: number
  protected readonly browserHostLongPollCapPerDevice: number
  protected readonly specializedLongPollCap: number
  readonly activeTransports: RpcTransport[] = []
  readonly transports: RuntimeTransportMetadata[] = []
  metadataOwnershipWatch: RuntimeMetadataOwnershipWatch | null = null
  // Count long-running dispatches separately from socket maxConnections (design §§3.1, 7).
  protected activeLongPolls = 0
  protected activeAgentWaitLongPolls = 0
  // Why: subset of activeLongPolls held by orchestration.ask, fenced by askLongPollCap.
  protected activeAskLongPolls = 0
  protected activeBrowserHostLongPolls = 0
  protected readonly activeBrowserHostLongPollsByDevice = new Map<string, number>()
  clientRequestsInFlight = 0
  lastClientRequestAt = Date.now()
  // Set once an idle stop commits: from then on no client message is dispatched.
  idleStopFenced = false
  /** An update candidate answers no client and names no runtime until its cutover commits. */
  candidateFenced = false

  constructor({
    runtime,
    userDataPath,
    pid = process.pid,
    platform = process.platform,
    keepaliveIntervalMs = KEEPALIVE_INTERVAL_MS,
    longPollCap = LONG_POLL_CAP,
    metadataOwnershipPollMs = RUNTIME_METADATA_OWNERSHIP_POLL_MS,
    fenceUntilCommitted = false,
    methods
  }: OrcaRuntimeRpcServerOptions) {
    this.runtime = runtime
    const registeredMethods = methods ?? EAGER_RPC_METHODS
    const lazyGroups = methods ? [] : DEFAULT_LAZY_RPC_METHOD_GROUPS
    this.dispatcher = new RpcDispatcher({ runtime, methods: registeredMethods, lazyGroups })
    // By declaration, so every subscription, current or future, is classified the same way.
    this.streamingMethods = new Set([
      ...eraseRpcMethods(registeredMethods)
        .filter(isStreamingMethod)
        .map((method) => method.name),
      ...lazyGroups.flatMap((group) => group.streamingNames ?? [])
    ])
    this.userDataPath = userDataPath
    this.pid = pid
    this.platform = platform
    this.candidateFenced = fenceUntilCommitted
    this.keepaliveIntervalMs = keepaliveIntervalMs
    this.longPollCap = longPollCap
    this.agentWaitLongPollCap = AGENT_WAIT_LONG_POLL_CAP
    this.metadataOwnershipPollMs = metadataOwnershipPollMs
    // Derive reservation from any caller-selected cap; do not make it independently configurable.
    this.askLongPollCap = Math.max(1, Math.floor(longPollCap * ASK_LONG_POLL_SHARE))
    this.browserHostLongPollCap = Math.max(
      1,
      Math.floor(longPollCap * BROWSER_HOST_LONG_POLL_SHARE)
    )
    this.browserHostLongPollCapPerDevice = Math.max(1, Math.floor(this.browserHostLongPollCap / 2))
    this.specializedLongPollCap = Math.max(1, Math.floor(longPollCap * SPECIALIZED_LONG_POLL_SHARE))
    this.runtime.configureNotificationDismissalStore(userDataPath)
  }

  /** The answer to a message that arrived while admission is fenced; never dispatched. */
  idleStopRefusal(rawMessage: string): RpcResponse {
    let id = 'unknown'
    try {
      const parsed: unknown = JSON.parse(rawMessage)
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'id' in parsed &&
        typeof parsed.id === 'string' &&
        parsed.id.length > 0
      ) {
        id = parsed.id
      }
    } catch {}
    if (this.candidateFenced) {
      // No runtime id: a client waiting on a restart must not read this build as the new server yet.
      return errorResponse(
        id,
        { runtimeId: '' },
        'runtime_unavailable',
        'This server is still completing an update; retry shortly.'
      )
    }
    const meta = { runtimeId: this.runtime.getRuntimeId() }
    return errorResponse(id, meta, RUNTIME_IDLE_STOPPED_ERROR_CODE, RUNTIME_IDLE_STOPPED_MESSAGE)
  }

  /** Counts a client message for idle exit, from receipt until its dispatch settles. */
  trackClientRequest<T>(work: () => Promise<T>): Promise<T> {
    this.clientRequestsInFlight += 1
    this.lastClientRequestAt = Date.now()
    return work().finally(() => {
      this.clientRequestsInFlight -= 1
      this.lastClientRequestAt = Date.now()
    })
  }
}
