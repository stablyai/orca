export type { FrameSend } from './rpc-frame-send'

// A request whose frame provably never reached a socket or send queue. Only the producer that
// refused it may mark it: message text is shared with delivery-unknown failures and proves nothing.
const notSentErrors = new WeakSet<Error>()

// Mark a fresh error at the site that refused the frame before any write was attempted.
export function markRpcNotSent<T extends Error>(error: T): T {
  notSentErrors.add(error)
  return error
}

export function isRpcNotSent(error: unknown): boolean {
  return error instanceof Error && notSentErrors.has(error)
}
