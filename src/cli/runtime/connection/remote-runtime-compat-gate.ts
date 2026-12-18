import { isHostPlatform } from '../../../shared/execution-host/host-platform-label'
import {
  pairedRuntimeConnectionToken,
  type PairedRuntimeConnection
} from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  describeRuntimeCompatBlock,
  evaluateRuntimeCompat
} from '../../../shared/remote-runtime/protocol/protocol-compat'
import {
  MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../shared/remote-runtime/protocol/protocol-version'
import type {
  RuntimeRequestSelection,
  RuntimeOrchestrationEnvelope,
  RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { recordRuntimeEnvironmentUsage } from '../../../shared/remote-runtime/host-store/runtime-environment-usage-record'
import { prepareRecipeVmEnvironmentCall } from '../pairing/recipe-vm-wake-gate'
import { sendReconnectingWslHost } from '../pairing/wsl-host-reconnect-gate'
import { resolveRemoteConnection } from '../pairing/runtime-remote-pairing'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { assertMachineRelays, relayedRefusalForCli } from './relayed-wsl-route'
import type { RelayedWslRoute } from './relayed-wsl-route-id'
import { RELAYED_WSL_WAKE_READ_METHOD } from '../../../shared/remote-runtime/relay/relayed-wsl-wake-read'

import type {
  sendWebSocketRequest,
  sendWebSocketRequestWithStatusPreflight,
  subscribeWebSocket
} from './websocket-transport'

type WebSocketTransport = {
  sendWebSocketRequest: typeof sendWebSocketRequest
  sendWebSocketRequestWithStatusPreflight: typeof sendWebSocketRequestWithStatusPreflight
  subscribeWebSocket?: typeof subscribeWebSocket
}

export class RemoteRuntimeCompatGate {
  private checked = false
  private connectionAfterWake: PairedRuntimeConnection | null = null
  private relayMachineName: Promise<string> | null = null
  private relayedHostStatus: RuntimeStatus | null = null

  constructor(
    private readonly userDataPath: string,
    /** For a relayed WSL host, the paired machine it is reached through. */
    private readonly environmentSelector: string | null,
    private readonly relayed: RelayedWslRoute | null = null,
    private readonly mayAskWslReconnect = false
  ) {}

  private async resolveLiveConnection(
    method: string,
    fallback: PairedRuntimeConnection
  ): Promise<PairedRuntimeConnection> {
    // A recipe VM's server is gone while the VM sleeps; only the desktop that owns it can wake it.
    if (
      this.environmentSelector &&
      (await prepareRecipeVmEnvironmentCall(
        this.userDataPath,
        this.environmentSelector,
        method
      )) === 'reload'
    ) {
      // A resume re-pairs the VM's server: this and later requests use the saved pairing.
      this.connectionAfterWake = await resolveRemoteConnection(
        this.userDataPath,
        null,
        this.environmentSelector
      )
    }
    return this.connectionAfterWake ?? fallback
  }

  async send<TResult>(args: {
    transport: WebSocketTransport
    connection: PairedRuntimeConnection
    method: string
    params: unknown
    timeoutMs: number
    responseTimeoutMs?: number
    signal?: AbortSignal
    envelope?: RuntimeOrchestrationEnvelope
    requestSelection?: RuntimeRequestSelection
    /** `orca status` on a WSL host: a probe that never wakes or reconnects it. */
    statusProbe?: boolean
  }): Promise<RuntimeRpcResponse<TResult>> {
    const connection = await this.resolveLiveConnection(args.method, args.connection)
    if (this.relayed) {
      return await this.sendRelayed(args, connection, this.relayed)
    }
    const response = await this.sendToSavedServer<TResult>(args, connection)
    if (response.ok) {
      this.recordUsage(
        this.connectionAfterWake ?? connection,
        response._meta.runtimeId,
        args.method === 'status.get' ? response.result : undefined
      )
    }
    return response
  }

  private async sendToSavedServer<TResult>(
    args: Parameters<RemoteRuntimeCompatGate['send']>[0],
    connection: PairedRuntimeConnection
  ): Promise<RuntimeRpcResponse<TResult>> {
    const { userDataPath, environmentSelector } = this
    if (!environmentSelector || !this.mayAskWslReconnect || args.statusProbe) {
      return await this.sendDirect<TResult>(args, connection)
    }
    return await sendReconnectingWslHost(
      { userDataPath, environmentSelector, timeoutMs: args.timeoutMs, signal: args.signal },
      (timeoutMs, reloaded) => {
        if (reloaded) {
          this.connectionAfterWake = reloaded
          // A reconnect may have replaced the server, so check its version again.
          this.checked = false
        }
        return this.sendDirect<TResult>({ ...args, timeoutMs }, reloaded ?? connection)
      }
    )
  }

  private async sendDirect<TResult>(
    args: Parameters<RemoteRuntimeCompatGate['send']>[0],
    connection: PairedRuntimeConnection
  ): Promise<RuntimeRpcResponse<TResult>> {
    if (!args.requestSelection && (this.checked || args.method === 'status.get')) {
      return args.transport.sendWebSocketRequest<TResult>(
        connection,
        args.method,
        args.params,
        args.timeoutMs,
        args.envelope,
        args.signal,
        args.responseTimeoutMs
      )
    }
    return args.transport.sendWebSocketRequestWithStatusPreflight<TResult>(
      connection,
      args.method,
      args.params,
      args.timeoutMs,
      (response) => {
        if (response.ok === false) {
          throw new RuntimeRpcFailureError(response)
        }
        this.noteVerifiedStatus(response.result)
        this.recordUsage(connection, response._meta.runtimeId, response.result)
      },
      args.envelope,
      args.requestSelection,
      args.signal,
      args.responseTimeoutMs
    )
  }

  // A relayed reply names the WSL host. Only its machine's preflight describes the pairing.
  private recordUsage(
    connection: PairedRuntimeConnection,
    runtimeId: string,
    status?: unknown
  ): void {
    if (!this.environmentSelector) {
      return
    }
    const platform =
      status && typeof status === 'object' && 'hostPlatform' in status
        ? status.hostPlatform
        : undefined
    recordRuntimeEnvironmentUsage(this.userDataPath, this.environmentSelector, {
      runtimeId,
      hostPlatform: isHostPlatform(platform) ? platform : undefined,
      pairingDeviceToken: pairedRuntimeConnectionToken(connection)
    })
  }

  // Every relayed call is vetted on its own socket: the machine's status that vouches for the relay
  // is the one the call rides on. The call runs on the WSL host, so its compat and its request
  // selection are judged against the host's own status, read once like the direct path's check.
  private async sendRelayed<TResult>(
    args: Parameters<RemoteRuntimeCompatGate['send']>[0],
    connection: PairedRuntimeConnection,
    route: RelayedWslRoute
  ): Promise<RuntimeRpcResponse<TResult>> {
    const name = await (this.relayMachineName ??= this.readMachineName(route.pairedEnvironmentId))
    const selection = args.requestSelection
    // The host's status and the call ride different sockets here, so neither vouches for the other.
    if (selection?.separateSocketRefusal) {
      throw new RuntimeClientError('invalid_argument', selection.separateSocketRefusal, {
        requestSent: false
      })
    }
    const statusOnly = args.method === 'status.get' && !selection
    const call = { method: args.method, params: args.params, envelope: args.envelope }
    if (this.relayedHostStatus && !selection && !statusOnly) {
      return await this.sendVetted<TResult>(args, connection, route, name, call)
    }
    const read = () => this.readRelayedHostStatus<TResult>(args, connection, route, name)
    let status = await read()
    if (isHostUnreachable(status)) {
      if (args.statusProbe) {
        return relayedProbeRefusal(status, name)
      }
      // The relay judges a link by the request that opens it: a status read is a probe it lets
      // wake a host Orca stopped idle only rarely, while a person's call always may. This command
      // is a person's, so a cheap read wakes the host, and its status is read again.
      await this.sendVetted(args, connection, route, name, { method: RELAYED_WSL_WAKE_READ_METHOD })
      status = await read()
    }
    if (statusOnly || status.ok === false) {
      if (status.ok === false && !statusOnly) {
        throw new RuntimeRpcFailureError(status)
      }
      return status
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a status.get reply is the host's RuntimeStatus.
    const hostStatus = status.result as RuntimeStatus
    return await this.sendVetted<TResult>(args, connection, route, name, {
      ...call,
      selection: selection && {
        ...selection,
        paramsForStatus: () => selection.paramsForStatus(hostStatus)
      }
    })
  }

  /** The WSL host's own status read, noted for compat once it answers. */
  private async readRelayedHostStatus<TResult>(
    args: Parameters<RemoteRuntimeCompatGate['send']>[0],
    connection: PairedRuntimeConnection,
    route: RelayedWslRoute,
    name: string
  ): Promise<RuntimeRpcResponse<TResult>> {
    // `orca status`/`orca open` probe: tagged so the machine's relay never wakes the host for it.
    const response = await this.sendVetted<TResult>(args, connection, route, name, {
      method: 'status.get',
      envelope: args.statusProbe ? { idlePassive: true } : undefined
    })
    if (response.ok) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a status.get reply is the host's RuntimeStatus.
      this.noteRelayedHostStatus(response.result as RuntimeStatus)
    }
    return response
  }

  private noteRelayedHostStatus(status: RuntimeStatus): void {
    this.noteVerifiedStatus(status)
    this.relayedHostStatus = status
  }

  /** One call to the WSL host, sent only once the machine's own status on its socket vouches. */
  private async sendVetted<TResult>(
    args: Parameters<RemoteRuntimeCompatGate['send']>[0],
    connection: PairedRuntimeConnection,
    route: RelayedWslRoute,
    name: string,
    call: {
      method: string
      params?: unknown
      envelope?: RuntimeOrchestrationEnvelope
      selection?: RuntimeRequestSelection
    }
  ): Promise<RuntimeRpcResponse<TResult>> {
    let machineRuntimeId: string | null = null
    const response = await args.transport.sendWebSocketRequestWithStatusPreflight<TResult>(
      connection,
      call.method,
      call.params,
      args.timeoutMs,
      (status) => {
        if (status.ok === false) {
          throw new RuntimeRpcFailureError(status)
        }
        assertMachineRelays(status, name)
        // The machine relays every call, so it must speak this client's protocol too.
        assertRuntimeCompatible(status.result)
        machineRuntimeId = status._meta.runtimeId
        this.recordUsage(connection, machineRuntimeId, status.result)
      },
      {
        ...call.envelope,
        executionHost: route.executionHost,
        // Not a status read: it is refused first, so one command makes one reconnect attempt.
        ...(call.method === 'status.get' ? {} : { personAsked: true as const })
      },
      call.selection,
      args.signal,
      // Status and wake reads reuse these args; only the call itself may wait longer.
      call.method === args.method ? args.responseTimeoutMs : undefined
    )
    return relayedRefusalForCli(response, { name, runtimeId: machineRuntimeId })
  }

  private async readMachineName(pairedEnvironmentId: string): Promise<string> {
    const environments = await listEnvironments(this.userDataPath).catch(() => [])
    return (
      environments.find((saved) => saved.id === pairedEnvironmentId)?.name ?? pairedEnvironmentId
    )
  }

  async subscribe<TResult>(args: {
    transport: Required<WebSocketTransport>
    connection: PairedRuntimeConnection
    method: string
    params: unknown
    timeoutMs: number
    signal?: AbortSignal
    callbacks: Parameters<typeof subscribeWebSocket<TResult>>[4]
  }): Promise<{ unsubscribe: () => void }> {
    const connection = await this.resolveLiveConnection(args.method, args.connection)
    if (this.relayed ? !this.relayedHostStatus : !this.checked) {
      const status = await this.send<RuntimeStatus>({
        ...args,
        method: 'status.get',
        params: undefined
      })
      if (status.ok === false) {
        throw new RuntimeRpcFailureError(status)
      }
      if (!this.relayed) {
        this.noteVerifiedStatus(status.result)
      }
    }
    if (this.relayed) {
      const route = this.relayed
      const name = await (this.relayMachineName ??= this.readMachineName(route.pairedEnvironmentId))
      const handle = await args.transport.subscribeWebSocket<TResult>(
        connection,
        args.method,
        args.params,
        args.timeoutMs,
        args.callbacks,
        {
          signal: args.signal,
          envelope: { executionHost: route.executionHost },
          beforeSubscribe: async (sendRequest) => {
            // Verify machine relay support on the same authenticated socket before routing.
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get replies with RuntimeStatus.
            const status = (await sendRequest(
              'status.get',
              undefined,
              args.timeoutMs
            )) as RuntimeRpcResponse<RuntimeStatus>
            if (status.ok === false) {
              throw new RuntimeRpcFailureError(status)
            }
            assertMachineRelays(status, name)
            assertRuntimeCompatible(status.result)
            recordRuntimeEnvironmentUsage(this.userDataPath, route.pairedEnvironmentId, {
              runtimeId: status._meta.runtimeId
            })
            this.checked = true
          }
        }
      )
      return { unsubscribe: () => handle.close() }
    }
    const handle = await args.transport.subscribeWebSocket<TResult>(
      connection,
      args.method,
      args.params,
      args.timeoutMs,
      args.callbacks,
      { signal: args.signal }
    )
    return { unsubscribe: () => handle.close() }
  }

  noteVerifiedStatus(status: RuntimeStatus): void {
    assertRuntimeCompatible(status)
    this.checked = true
  }
}

/** Its machine can't reach the WSL host now: stopped, or stopped idle by its Orca. */
function isHostUnreachable(response: RuntimeRpcResponse<unknown>): boolean {
  return response.ok === false && response.error.code === 'remote_runtime_unavailable'
}

/** `orca status` reads without waking, so it says the host may only be idle. */
function relayedProbeRefusal<TResult>(
  response: RuntimeRpcResponse<TResult>,
  machineName: string
): RuntimeRpcResponse<TResult> {
  if (response.ok) {
    return response
  }
  const message = `${machineName} can’t reach this WSL host right now: it is idle or stopped. A command that names it wakes an idle host; start a stopped one in Orca on ${machineName}.`
  return { ...response, error: { ...response.error, message } }
}

function assertRuntimeCompatible(status: RuntimeStatus): void {
  const verdict = evaluateRuntimeCompat({
    clientProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleServerProtocolVersion: MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
    serverProtocolVersion: status.runtimeProtocolVersion ?? status.protocolVersion,
    serverMinCompatibleClientProtocolVersion:
      status.minCompatibleRuntimeClientVersion ?? status.minCompatibleMobileVersion
  })
  if (verdict.kind === 'blocked') {
    throw new RuntimeClientError('incompatible_runtime', describeRuntimeCompatBlock(verdict))
  }
}
