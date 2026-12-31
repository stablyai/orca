import { isMethodUnknown } from '#shared/older-versions/hosts-before'
import { isHostPlatform } from '../../../shared/execution-host/host-platform-label'
import {
  pairedRuntimeConnectionIdentity,
  pairedRuntimeConnectionToken,
  type PairedRuntimeConnection
} from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  describeRuntimeCompatBlock,
  evaluateRuntimeStatusCompat
} from '../../../shared/remote-runtime/protocol/protocol-compat'
import type {
  RuntimeRequestSelection,
  RuntimeOrchestrationEnvelope,
  RuntimeRpcFailure,
  RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { recordRuntimeEnvironmentUsage } from '../../../shared/remote-runtime/host-store/runtime-environment-usage-record'
import { readOrcaCliVersion } from '../../cli-version'
import { prepareRecipeVmEnvironmentCall } from '../pairing/recipe-vm-wake-gate'
import { sendReconnectingWslHost } from '../pairing/wsl-host-reconnect-gate'
import { resolveRemoteConnection } from '../pairing/runtime-remote-pairing'
import { normalizeAppVersion, remoteRefusal } from './client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { assertMachineRelays, relayedRefusalForCli } from './relayed-wsl-route'
import type { RelayedWslRoute } from './relayed-wsl-route-id'
import { RELAYED_WSL_WAKE_READ_METHOD } from '../../../shared/remote-runtime/relay/relayed-wsl-wake-read'

import type {
  sendWebSocketRequest,
  sendWebSocketRequestWithStatusPreflight
} from './websocket-transport'

type WebSocketTransport = {
  sendWebSocketRequest: typeof sendWebSocketRequest
  sendWebSocketRequestWithStatusPreflight: typeof sendWebSocketRequestWithStatusPreflight
}

export class RemoteRuntimeCompatGate {
  private checked = false
  private connectionAfterWake: PairedRuntimeConnection | null = null
  private serverName: string | null = null
  private verifiedVersion: { runtimeId: string | null; version: string | null } | null = null
  private relayedHostStatus: RuntimeStatus | null = null

  constructor(
    private readonly userDataPath: string,
    /** For a relayed WSL host, the paired machine it is reached through. */
    private readonly environmentSelector: string | null,
    private readonly relayed: RelayedWslRoute | null = null,
    private readonly mayAskWslReconnect = false
  ) {}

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
    if (this.environmentSelector) {
      this.serverName ??= await this.readServerName(this.environmentSelector)
    }
    // A recipe VM's server is gone while the VM sleeps; only the desktop that owns it can wake it.
    if (
      this.environmentSelector &&
      (await prepareRecipeVmEnvironmentCall(
        this.userDataPath,
        this.environmentSelector,
        args.method
      )) === 'reload'
    ) {
      // A resume re-pairs the VM's server: this and later requests use the saved pairing.
      const previous = this.connectionAfterWake ?? args.connection
      const reloaded = await resolveRemoteConnection(
        this.userDataPath,
        null,
        this.environmentSelector
      )
      this.connectionAfterWake = reloaded
      if (!reloaded || !samePairedConnection(previous, reloaded)) {
        this.checked = false
        this.verifiedVersion = null
      }
    }
    const connection = this.connectionAfterWake ?? args.connection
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
      if (args.method === 'status.get') {
        this.verifiedVersion = verifiedVersionFromStatus(response.result, response._meta.runtimeId)
      }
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
          this.verifiedVersion = null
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
        this.noteVerifiedStatus(response.result, response._meta.runtimeId)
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
    const name = this.serverName ?? route.pairedEnvironmentId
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
      this.noteRelayedHostStatus(response.result as RuntimeStatus, response._meta.runtimeId)
    }
    return response
  }

  private noteRelayedHostStatus(status: RuntimeStatus, runtimeId?: string | null): void {
    this.noteVerifiedStatus(status, runtimeId)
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
        assertRuntimeCompatible(status.result, name)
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

  private async readServerName(selector: string): Promise<string> {
    const environments = await listEnvironments(this.userDataPath).catch(() => [])
    return environments.find((saved) => saved.id === selector)?.name ?? selector
  }

  noteVerifiedStatus(status: RuntimeStatus, runtimeId?: string | null): void {
    assertRuntimeCompatible(status, this.serverName ?? 'the server')
    this.verifiedVersion = verifiedVersionFromStatus(status, runtimeId ?? null)
    this.checked = true
  }

  refusal(response: RuntimeRpcFailure, method: string): RuntimeRpcFailureError {
    const replyRuntimeId = response._meta?.runtimeId || null
    if (
      this.verifiedVersion?.runtimeId &&
      replyRuntimeId &&
      replyRuntimeId !== this.verifiedVersion.runtimeId
    ) {
      this.verifiedVersion = null
    }
    const serverVersion = this.verifiedVersion?.version ?? null
    return remoteRefusal(response, method, {
      serverName: this.serverName,
      serverVersion,
      clientVersion: isMethodUnknown(response.error) ? readOrcaCliVersion() : null,
      relayed: this.relayed !== null
    })
  }
}

function samePairedConnection(a: PairedRuntimeConnection, b: PairedRuntimeConnection): boolean {
  return (
    a.endpoint === b.endpoint &&
    a.hostPublicKeyB64 === b.hostPublicKeyB64 &&
    pairedRuntimeConnectionIdentity(a) === pairedRuntimeConnectionIdentity(b) &&
    a.pairedDeviceId === b.pairedDeviceId
  )
}

function verifiedVersionFromStatus(
  status: unknown,
  fallbackRuntimeId: string | null
): { runtimeId: string | null; version: string | null } {
  const record = status && typeof status === 'object' ? status : null
  const statusRuntimeId =
    record && 'runtimeId' in record && typeof record.runtimeId === 'string' && record.runtimeId
      ? record.runtimeId
      : null
  const appVersion = record && 'appVersion' in record ? record.appVersion : undefined
  return {
    runtimeId: statusRuntimeId ?? (fallbackRuntimeId || null),
    version: normalizeAppVersion(appVersion)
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

export function assertRuntimeCompatible(status: Partial<RuntimeStatus>, server: string): void {
  const verdict = evaluateRuntimeStatusCompat(status)
  if (verdict.kind === 'blocked') {
    throw new RuntimeClientError(
      'incompatible_runtime',
      describeRuntimeCompatBlock(verdict, server)
    )
  }
}
