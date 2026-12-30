/** Desktop-to-WSL-host pushes: serialized per host, retried until a newer push for that host supersedes it. */
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'

/** A failed push is retried, since the host otherwise keeps the old value until it reconnects. */
export const WSL_HOST_PUSH_RETRY_DELAYS_MS = [5_000, 30_000, 120_000] as const

export type WslOrcadHostPushQueue = {
  pending: Map<string, Promise<void>>
  generations: Map<string, number>
}

export function createWslOrcadHostPushQueue(): WslOrcadHostPushQueue {
  return { pending: new Map(), generations: new Map() }
}

/** Drops the host's retries, waiting ones too. */
export function cancelWslOrcadHostPushRetries(
  queue: WslOrcadHostPushQueue,
  environmentId: string
): void {
  queue.generations.delete(environmentId)
}

/** Serialized per host, so an older push can never land after a newer one. */
export function pushToWslOrcadHostWithRetry(
  queue: WslOrcadHostPushQueue,
  environmentId: string,
  pushOnce: () => Promise<void>,
  onFailure: (error: unknown) => void,
  retryDelaysMs: readonly number[] = WSL_HOST_PUSH_RETRY_DELAYS_MS,
  /** Takes over a failure that time won't fix (`outOfRetries`: nor did it); true if it will `retry`. */
  retryLater: (error: unknown, outOfRetries: boolean, retry: () => void) => boolean = () => false
): Promise<void> {
  const generation = (queue.generations.get(environmentId) ?? 0) + 1
  queue.generations.set(environmentId, generation)
  const attempt = (index: number): Promise<void> =>
    runKeyedSerializedOperation(queue.pending, environmentId, pushOnce).catch((error: unknown) => {
      onFailure(error)
      const retryAt = (next: number) => () => {
        // A newer push already carries the current value.
        if (queue.generations.get(environmentId) === generation) {
          void attempt(next)
        }
      }
      const delay = retryDelaysMs[index]
      if (retryLater(error, delay === undefined, retryAt(0)) || delay === undefined) {
        return
      }
      const timer = setTimeout(retryAt(index + 1), delay)
      timer.unref?.()
    })
  return attempt(0)
}
