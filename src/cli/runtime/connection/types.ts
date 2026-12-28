import type {
  RuntimeOrchestrationEnvelope,
  RuntimeRequestSelection,
  RuntimeRpcFailure
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { redactOrchestrationCompatibilitySecrets } from '../../../shared/orchestration/orchestration-compatibility-evidence'

export type OrchestrationContractProbe = {
  capabilities: readonly string[]
  runtimeId: string | undefined
}

export type RuntimeCallOptions = {
  timeoutMs?: number
  signal?: AbortSignal
  legacyTerminalPrompt?: true
  terminalPromptPreflight?: { runtimeId: string | null }
  /** The local runtime whose capabilities shaped this request; a restart must not redirect it to another. */
  preflightRuntimeId?: string | null | undefined
  requestSelection?: RuntimeRequestSelection
  /** Send under the replay-only contract: the runtime may replay or join this request id, never run it anew. */
  orchestrationReplayOnly?: true
  /** `orca status` on a WSL host: a probe that never wakes or reconnects it (a person's command does). */
  statusProbe?: true
} & RuntimeOrchestrationEnvelope

export class RuntimeClientError extends Error {
  readonly code: string
  // Structured recovery data is exposed in both human and JSON errors.
  readonly data?: unknown

  constructor(code: string, message: string, data?: unknown) {
    super(message)
    this.code = code
    this.data = redactOrchestrationCompatibilitySecrets(data)
  }
}

/** The dial failed before the host answered the handshake, so the request was never sent. */
export class RuntimeNeverConnectedError extends RuntimeClientError {}

/** The connection dropped before the reply, so the host may still run the request or have finished it. */
export class RuntimeConnectionLostError extends RuntimeClientError {}

export class RuntimeRpcFailureError extends RuntimeClientError {
  readonly response: RuntimeRpcFailure

  constructor(response: RuntimeRpcFailure) {
    super(response.error.code, response.error.message, response.error.data)
    this.response = {
      ...response,
      error: {
        ...response.error,
        ...(response.error.data === undefined ? {} : { data: this.data })
      }
    }
  }
}

/** The RPC failure belongs to a staged reply read, after the original reply was staged. */
export class RuntimeStagedReplyReadError extends RuntimeRpcFailureError {}
