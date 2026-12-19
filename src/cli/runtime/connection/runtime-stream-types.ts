import type { RuntimeClientError } from './types'

/** Why a stream stopped: the caller closed it, the runtime ended or failed it, or the link dropped. */
export type RuntimeStreamEnd =
  | { kind: 'closed' }
  | { kind: 'error'; error: RuntimeClientError }
  | { kind: 'disconnected' }

export type RuntimeStreamCallbacks = {
  /** One `result` the runtime streamed for this subscription, in order. */
  onFrame: (result: unknown) => void
}

/** One live subscription plus request/reply on the same connection, so the host sees one client.
 *  `request` resolves with the reply's unvalidated `result`; callers narrow it. */
export type RuntimeStream = {
  request: (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>
  close: () => void
  /** Settles once, when the stream stops for any reason; never rejects. */
  readonly ended: Promise<RuntimeStreamEnd>
}

export const RUNTIME_STREAM_REQUEST_TIMEOUT_MS = 30_000
