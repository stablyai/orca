import type {
  RuntimeRpcFailure,
  RuntimeRpcResponse
} from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { memberRefusalMessage } from '@/lib/bots/bot-member-refusal'
import { isRelayedPairingRefusal } from '../../../../../shared/remote-runtime/relay/relayed-pairing-refusal'
import { FILE_WRITE_REFUSED_CODE } from '../../../../../shared/file-write/file-write-disk-precondition'

// Why: the CLI reads the same flattened tokens, so the matcher lives in shared and both clients use one copy.

/** A local identity guard rejected the request before dispatch, not a lost reply. */
export class RuntimeConnectionChangedBeforeSendError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RuntimeConnectionChangedBeforeSendError'
  }
}

export class RuntimeRpcCallError extends Error {
  readonly code: string
  readonly response: RuntimeRpcFailure
  /** The runtime that refused, when the caller knows it: its words call it "this computer". */
  readonly target?: RuntimeClientTarget

  constructor(response: RuntimeRpcFailure, target?: RuntimeClientTarget) {
    super(memberRefusalMessage(response.error.data) ?? response.error.message)
    this.name = 'RuntimeRpcCallError'
    this.code = response.error.code
    this.response = response
    this.target = target
  }
}

/** The computer relaying this WSL host refuses this client: only pairing again helps, never a retry. */
export function isPairingRefusedError(error: unknown): error is RuntimeRpcCallError {
  return error instanceof RuntimeRpcCallError && isRelayedPairingRefusal(error.response.error)
}

export function unwrapRuntimeRpcResult<TResult>(response: RuntimeRpcResponse<TResult>): TResult {
  if (response.ok === false) {
    throw new RuntimeRpcCallError(response)
  }
  return response.result
}

export function runtimeRpcErrorData(error: unknown): object {
  // Orca Web's transport errors carry it themselves.
  const data =
    error instanceof RuntimeRpcCallError
      ? error.response.error.data
      : error instanceof Error && 'data' in error
        ? error.data
        : undefined
  return typeof data === 'object' && data !== null ? data : {}
}

/** The request never left this client, so nothing on the host can have run. */
export function isRuntimeRequestUnsent(error: unknown): boolean {
  const data = runtimeRpcErrorData(error)
  return 'requestSent' in data && data.requestSent === false
}

/** Older hosts send these refusals as runtime_error, which stays an unknown outcome. */
export function isRuntimeFileWriteRefusal(error: unknown): error is RuntimeRpcCallError {
  return error instanceof RuntimeRpcCallError && error.code === FILE_WRITE_REFUSED_CODE
}

// Mobile tokens refuse nonallowlisted methods as forbidden; surface one scope banner instead of empty/retrying UI.
export function isRuntimeScopeForbiddenError(error: unknown): boolean {
  return error instanceof RuntimeRpcCallError && error.code === 'forbidden'
}
