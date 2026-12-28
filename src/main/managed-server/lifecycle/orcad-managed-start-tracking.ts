// Kept apart from the managed stack, so asking about a start does not load it.
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { ORCAD_STARTUP_READINESS_TIMEOUT_MS } from '#shared/remote-runtime/orcad-distribution/orcad-profile-preflight'

const running = new Set<{ environmentId: string; settled: Promise<void> }>()
const advancedAt = new Map<string, number>()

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

/** Waits out the starts under way; true when one got further after `since` (`performance.now()`). */
export async function managedOrcadStartedSince(
  environmentId: string,
  since: number
): Promise<boolean> {
  const starts = [...running].filter((entry) => entry.environmentId === environmentId)
  // A redeploy's upload can take far longer than anyone waits on Connect.
  await withTimeout<unknown>(
    Promise.all(starts.map((entry) => entry.settled)),
    ORCAD_STARTUP_READINESS_TIMEOUT_MS,
    null
  )
  return (advancedAt.get(environmentId) ?? -Infinity) >= since
}
