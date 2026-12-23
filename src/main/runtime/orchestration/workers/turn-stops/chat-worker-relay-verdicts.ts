// A relay verdict lists the daemon's relays, so each recovering worker asks at most once a minute,
// and concurrent failures of one worker share one ask. Each answer leaves on its own one-shot timer,
// so the cache holds only the workers that failed within the last minute.
export const RELAY_ASK_INTERVAL_MS = 60_000

export type ChatWorkerRunVerdict = 'live' | 'unverifiable' | 'exited'

const asks = new Map<string, Promise<ChatWorkerRunVerdict>>()

/** `runKey` names the session and the run it asks about. */
export function sharedRelayVerdict(
  runKey: string,
  ask: () => Promise<ChatWorkerRunVerdict>
): Promise<ChatWorkerRunVerdict> {
  const asked = asks.get(runKey)
  if (asked) {
    return asked
  }
  const verdict = ask()
  asks.set(runKey, verdict)
  setTimeout(() => {
    if (asks.get(runKey) === verdict) {
      asks.delete(runKey)
    }
  }, RELAY_ASK_INTERVAL_MS).unref?.()
  return verdict
}

export function cachedRelayVerdictCount(): number {
  return asks.size
}
