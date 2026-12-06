import type { RpcEnvelopeFields } from './rpc-envelope-fields'
import type { RpcResponse } from './rpc-wire-types'

// Raw requests validate neither method, params nor result; use typed operations before treating replies as declared values.
// The request-port boundary inventory fences every remaining raw user and may only shrink.

export type SendRequestOptions = {
  /** Local ownership only; never part of a wire envelope. */
  signal?: AbortSignal
  /** Local assertion, after the connect wait and immediately before frame admission. */
  beforeSend?: () => void
  /** The hosted catalog counts physical staged replies rather than the assembled copy. */
  onWorktreeCatalogHop?: (reply: RpcResponse) => void
  /** Let the hosted catalog read a legacy worktree.ps staging handle itself. */
  returnWorktreeCatalogStage?: true
  timeoutMs?: number
  /** Include the connect wait in the caller's timeout budget. */
  budgetSpansConnect?: boolean
  /** Reject instead of replaying the request after reconnect. */
  failWhenDisconnected?: boolean
  /** Extra top-level wire fields; the transport's own always win. */
  envelope?: RpcEnvelopeFields
}

export type UnvalidatedRpcRequestPort = {
  sendRequest: (
    method: string,
    params?: unknown,
    options?: SendRequestOptions
  ) => Promise<RpcResponse>
}
