import { delayUnlessAborted } from '../../shared/concurrency/abort-aware-delay'
import { sharedPromiseSettlementWaiters } from '../../shared/concurrency/promise-settlement-waiters'
import type { RelayedProviderChild } from './relayed-provider-child'

const REPLAY_SETTLE_WAIT_MS = 3_000
const REPLAY_SETTLE_RETRY_MS = 50

/** Children whose bounded wait already ran out: later sends don't wait again (acks still land). */
const waitSpent = new WeakSet<RelayedProviderChild>()

/** Acks what a reattach replayed once the chat's reader took it, as a hand-off does, within a
 *  bound: a stalled stdin write or reader leaves the replay unacked rather than holding a send. */
export async function settleRelayedReplay(
  child: RelayedProviderChild,
  signal?: AbortSignal
): Promise<boolean> {
  const stopped = (): boolean =>
    signal?.aborted === true || child.exited !== null || child.handedOff
  if (stopped()) {
    return false
  }
  if (waitSpent.has(child)) {
    return child.replayAcked()
  }
  // The replay reaches the reader in slices: ack each part handed on until all of it is acked.
  const until = Date.now() + REPLAY_SETTLE_WAIT_MS
  while (!stopped() && !child.replayAcked() && Date.now() < until) {
    const left = until - Date.now()
    await sharedPromiseSettlementWaiters(child.settle(true, left).catch(() => undefined))
      .wait({ timeoutMs: left, ...(signal ? { signal } : {}) })
      .catch(() => undefined)
    if (!stopped() && !child.replayAcked() && Date.now() < until) {
      await (signal
        ? delayUnlessAborted(REPLAY_SETTLE_RETRY_MS, signal)
        : new Promise((resolve) => setTimeout(resolve, REPLAY_SETTLE_RETRY_MS)))
    }
  }
  const acked = !stopped() && child.replayAcked()
  if (!stopped() && !acked) {
    waitSpent.add(child)
  }
  return acked
}
