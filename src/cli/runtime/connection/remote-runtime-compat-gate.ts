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

  constructor(
    private readonly userDataPath: string,
    private readonly environmentSelector: string | null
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
    recordUsage?: false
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
        this.recordUsage(response._meta.runtimeId, args.recordUsage)
      },
      args.envelope,
      args.requestSelection,
      args.signal
    )
  }

  /** Notes that this saved server was just used; a sweep over every server passes `false` to skip it. */
  recordUsage(runtimeId: string | null, record?: false): void {
    if (this.environmentSelector && record !== false) {
      recordRuntimeEnvironmentUsage(this.userDataPath, this.environmentSelector, { runtimeId })
    }
  }

  noteVerifiedStatus(status: RuntimeStatus): void {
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
    this.checked = true
  }
}
