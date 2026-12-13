import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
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
import { resolveRemoteConnection } from '../pairing/runtime-remote-pairing'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { assertMachineRelays, relayedRefusalForCli } from './relayed-wsl-route'
import type { RelayedWslRoute } from './relayed-wsl-route-id'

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
  private relayMachineName: Promise<string> | null = null
  private relayedHostStatus: RuntimeStatus | null = null

  constructor(
    private readonly userDataPath: string,
    /** For a relayed WSL host, the paired machine it is reached through. */
    private readonly environmentSelector: string | null,
    private readonly relayed: RelayedWslRoute | null = null
  ) {}

  async send<TResult>(args: {
    transport: WebSocketTransport
    connection: PairedRuntimeConnection
    method: string
    params: unknown
    timeoutMs: number
    signal?: AbortSignal
    envelope?: RuntimeOrchestrationEnvelope
    requestSelection?: RuntimeRequestSelection
  }): Promise<RuntimeRpcResponse<TResult>> {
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
      this.connectionAfterWake = await resolveRemoteConnection(
        this.userDataPath,
        null,
        this.environmentSelector
      )
    }
    const connection = this.connectionAfterWake ?? args.connection
    if (this.relayed) {
      return await this.sendRelayed(args, connection, this.relayed)
    }
    if (!args.requestSelection && (this.checked || args.method === 'status.get')) {
      return args.transport.sendWebSocketRequest<TResult>(
        connection,
        args.method,
        args.params,
        args.timeoutMs,
        args.envelope,
        args.signal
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
        if (this.environmentSelector) {
          recordRuntimeEnvironmentUsage(this.userDataPath, this.environmentSelector, {
            runtimeId: response._meta.runtimeId
          })
        }
      },
      args.envelope,
      args.requestSelection,
      args.signal
    )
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
    const statusOnly = args.method === 'status.get' && !selection
    const call = { method: args.method, params: args.params, envelope: args.envelope }
    if (statusOnly || (this.relayedHostStatus && !selection)) {
      const sent = await this.sendVetted<TResult>(args, connection, route, name, call)
      if (statusOnly && sent.ok) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a status.get reply is the host's RuntimeStatus.
        this.noteRelayedHostStatus(sent.result as RuntimeStatus)
      }
      return sent
    }
    let hostStatus = await this.readRelayedHostStatus(args, connection, route, name)
    if (!hostStatus) {
      // The relay judges a link by the request that opens it: a status read is a probe it lets
      // wake a host Orca stopped idle only rarely, while a person's call always may. This call is
      // the person's, so it opens the link itself; the host's status is read on the next call.
      if (!selection) {
        return await this.sendVetted<TResult>(args, connection, route, name, call)
      }
      // A selection needs the host's status before its call: a person's read wakes it first.
      await this.sendVetted(args, connection, route, name, { method: RELAYED_WAKE_METHOD })
      hostStatus = await this.readRelayedHostStatus(args, connection, route, name)
      if (!hostStatus) {
        throw new RuntimeClientError(
          'remote_runtime_unavailable',
          `${name} can’t reach this WSL host right now. If it’s stopped, start it in Orca on ${name}, then try again.`
        )
      }
    }
    const status = hostStatus
    return await this.sendVetted<TResult>(args, connection, route, name, {
      ...call,
      selection: selection && {
        ...selection,
        paramsForStatus: () => selection.paramsForStatus(status)
      }
    })
  }

  /** The WSL host's own status; null when its machine can't reach it now (stopped or idle). */
  private async readRelayedHostStatus(
    args: Parameters<RemoteRuntimeCompatGate['send']>[0],
    connection: PairedRuntimeConnection,
    route: RelayedWslRoute,
    name: string
  ): Promise<RuntimeStatus | null> {
    const response = await this.sendVetted<RuntimeStatus>(args, connection, route, name, {
      method: 'status.get'
    })
    if (response.ok === false) {
      if (response.error.code === 'remote_runtime_unavailable') {
        return null
      }
      throw new RuntimeRpcFailureError(response)
    }
    this.noteRelayedHostStatus(response.result)
    return response.result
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
        recordRuntimeEnvironmentUsage(this.userDataPath, route.pairedEnvironmentId, {
          runtimeId: status._meta.runtimeId
        })
      },
      { ...call.envelope, executionHost: route.executionHost },
      call.selection,
      args.signal
    )
    return relayedRefusalForCli(response, { name, runtimeId: machineRuntimeId })
  }

  private async readMachineName(pairedEnvironmentId: string): Promise<string> {
    const environments = await listEnvironments(this.userDataPath).catch(() => [])
    return (
      environments.find((saved) => saved.id === pairedEnvironmentId)?.name ?? pairedEnvironmentId
    )
  }

  noteVerifiedStatus(status: RuntimeStatus): void {
    assertRuntimeCompatible(status)
    this.checked = true
  }
}

// A person's cheap read, sent only to wake a relayed host before a call that needs its status.
const RELAYED_WAKE_METHOD = 'repo.list'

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
