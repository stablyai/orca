// Kept apart from the managed stack, so asking about a start does not load it.
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { ORCAD_STARTUP_READINESS_TIMEOUT_MS } from '#shared/remote-runtime/orcad-distribution/orcad-profile-preflight'

const running = new Set<{ environmentId: string; settled: Promise<void> }>()
const advancedAt = new Map<string, number>()
const waits = new Set<{ environmentId: string; stop: (stopped: true) => void }>()

/** `start` resolves true when it started the server or leaves that to a redeploy. */
export function trackManagedOrcadStart(environmentId: string, start: Promise<boolean>): void {
  const entry = {
    environmentId,
    settled: start
      .then((advanced) => {
        if (advanced) {
          advancedAt.set(environmentId, performance.now())
        }
      })
      .catch(() => {})
      .finally(() => {
        running.delete(entry)
      })
  }
  running.add(entry)
}

/** A user's Disconnect ends the waits at once; the starts themselves go on. */
export function stopWaitingForManagedOrcadStarts(environmentId: string): void {
  for (const wait of waits) {
    if (wait.environmentId === environmentId) {
      wait.stop(true)
    }
  }
}

/** Waits out the starts under way; true when the host is worth asking again: a start got further
 *  after `since` (`performance.now()`), or the user disconnected it meanwhile. */
export async function managedOrcadStartedSince(
  environmentId: string,
  since: number
): Promise<boolean> {
  const starts = [...running].filter((entry) => entry.environmentId === environmentId)
  const stopped = Promise.withResolvers<boolean>()
  const wait = { environmentId, stop: stopped.resolve }
  waits.add(wait)
  // A redeploy's upload can take far longer than anyone waits on Connect.
  const disconnected = await withTimeout(
    Promise.race([
      stopped.promise,
      Promise.all(starts.map((entry) => entry.settled)).then(() => false)
    ]),
    ORCAD_STARTUP_READINESS_TIMEOUT_MS,
    false
  )
  waits.delete(wait)
  return disconnected || (advancedAt.get(environmentId) ?? -Infinity) >= since
}
