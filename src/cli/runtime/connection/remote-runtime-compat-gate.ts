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
  RuntimeOrchestrationEnvelope,
  RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { recordRuntimeEnvironmentUsage } from '../../../shared/remote-runtime/host-store/runtime-environment-usage-record'
import { prepareRecipeVmEnvironmentCall } from '../pairing/recipe-vm-wake-gate'
import { resolveRemoteConnection } from '../pairing/runtime-remote-pairing'
import { RuntimeClientError, RuntimeRpcFailureError, type RuntimeCallOptions } from './types'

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
    envelope?: RuntimeOrchestrationEnvelope
    options?: Pick<
      RuntimeCallOptions,
      'signal' | 'requestSelection' | 'preflightRuntimeId' | 'terminalPromptPreflight'
    >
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
    const rawPinned =
      args.options?.preflightRuntimeId ?? args.options?.terminalPromptPreflight?.runtimeId
    const pinnedRuntimeId = typeof rawPinned === 'string' && rawPinned.length > 0 ? rawPinned : null
    if (
      !args.options?.requestSelection &&
      !pinnedRuntimeId &&
      (this.checked || args.method === 'status.get')
    ) {
      return args.transport.sendWebSocketRequest<TResult>(
        connection,
        args.method,
        args.params,
        args.timeoutMs,
        args.envelope,
        args.options?.signal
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
        if (pinnedRuntimeId && response._meta.runtimeId !== pinnedRuntimeId) {
          throw new RuntimeClientError(
            'runtime_environment_changed',
            'The paired Orca runtime changed after capability preflight; retry the command.'
          )
        }
        this.noteVerifiedStatus(response.result)
        if (this.environmentSelector) {
          recordRuntimeEnvironmentUsage(this.userDataPath, this.environmentSelector, {
            runtimeId: response._meta.runtimeId
          })
        }
      },
      args.envelope,
      args.options?.requestSelection,
      args.options?.signal
    )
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
