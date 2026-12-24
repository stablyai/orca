import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { waitForRpcClientReconnected } from '../../transport/rpc/rpc-client-reconnect-wait'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import {
  getWorktreeCreateReplayWindowMs,
  type WorktreeCreateIdempotencySupport
} from './worktree-create-idempotency-policy'

// Cutover can lose a reply after the host acted; replay only with the caller’s unchanged dedupe identity.
const CUTOVER_MAX_RETRIES = 5

// Socket closes can also lose delivery without a generation bump; replay the same identity.
const AMBIGUOUS_MAX_RETRIES = 2

export const AMBIGUOUS_RECONNECT_WAIT_MS = 20_000

// Durable ledgers safely answer or refuse any replay; in-memory dedupe is safe only within its guaranteed window.
export type AmbiguousDeliveryReplay =
  | { kind: 'durable'; reconnectWaitMs?: number }
  | { kind: 'window'; support: WorktreeCreateIdempotencySupport }

// Resend the identical identity after ambiguous delivery; return definite answers untouched.
// A refusal after reconnection does not prove what the first attempt did; expose replayed to the caller.
export async function sendReplayingAmbiguousDelivery(
  client: RpcClient,
  send: (attempt: { replayOnly: boolean }) => Promise<RpcResponse>,
  replay: AmbiguousDeliveryReplay | null
): Promise<{ response: RpcResponse; replayed: boolean }> {
  let migrationRetry = 0
  let ambiguousRetry = 0
  let lastAmbiguousError: unknown
  const firstSentAt = Date.now()
  let replayDeadlineAt: number | null = null
  for (;;) {
    try {
      // Keep the transport promise’s original rejection object; delivery-unknown is tracked by WeakSet identity.
      const response = await send({ replayOnly: lastAmbiguousError !== undefined })
      return { response, replayed: migrationRetry > 0 || ambiguousRetry > 0 }
    } catch (error) {
      if (!replay) {
        throw error
      }
      // A replay that never reached the wire cannot resolve an earlier lost reply.
      const deliveryUnknown = isRpcDeliveryUnknown(error)
      if (deliveryUnknown) {
        lastAmbiguousError = error
      }
      if (isLogicalClientCutoverError(error)) {
        if (migrationRetry >= CUTOVER_MAX_RETRIES) {
          throw lastAmbiguousError ?? error
        }
        migrationRetry += 1
        // Cutover errors arrive only after an authenticated replacement is installed, so retry immediately.
        continue
      }
      if (!deliveryUnknown || ambiguousRetry >= AMBIGUOUS_MAX_RETRIES) {
        throw lastAmbiguousError ?? error
      }
      // A legacy cache may expire before a request timeout; durable receipts refuse unsafe replay.
      if (replay.kind === 'window' && client.getState() === 'connected') {
        throw error
      }
      // Keep the legacy deadline fixed; the host itself refuses expired durable operation IDs.
      replayDeadlineAt ??=
        replay.kind === 'durable' ? Infinity : resolveReplayDeadline(firstSentAt, replay.support)
      const remainingWindowMs = replayDeadlineAt - Date.now()
      if (remainingWindowMs <= 0) {
        throw error
      }
      ambiguousRetry += 1
      // Disconnected transports must reconnect before resend; bound the wait even for durable IDs.
      if (
        !(await waitForRpcClientReconnected(
          client,
          Math.min(
            (replay.kind === 'durable' ? replay.reconnectWaitMs : undefined) ??
              AMBIGUOUS_RECONNECT_WAIT_MS,
            remainingWindowMs
          )
        ))
      ) {
        throw error
      }
    }
  }
}

// Measure legacy dedupe expiry from send time so unrelated inbound frames cannot stretch the window.
function resolveReplayDeadline(
  firstSentAt: number,
  support: WorktreeCreateIdempotencySupport
): number {
  return firstSentAt + getWorktreeCreateReplayWindowMs(support)
}
