import type { ListSessionsResult } from './daemon-rpc-contract'

function isRelayCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * Live PTYs plus agents still running: what a stop would actually end. Ended relays kept for
 * collection don't count. Null (unknown, so keep the daemon) when the payload or a session's
 * liveness is malformed, a relay count is invalid or inconsistent, or the daemon holds relays but
 * doesn't say which run.
 */
export function countRunningDaemonWork(
  result: ListSessionsResult | null | undefined
): number | null {
  if (
    !result ||
    !Array.isArray(result.sessions) ||
    // A session whose liveness isn't a boolean might be a live PTY: don't count it as stopped.
    !result.sessions.every((session) => typeof session?.isAlive === 'boolean')
  ) {
    return null
  }
  const held = result.liveRelays ?? undefined
  const running = result.runningRelays ?? undefined
  if (
    (held !== undefined && !isRelayCount(held)) ||
    (running !== undefined && !isRelayCount(running)) ||
    (held !== undefined && running !== undefined && running > held) ||
    (held !== undefined && held > 0 && running === undefined)
  ) {
    return null
  }
  const ptys = result.sessions.filter((session) => session.isAlive).length
  return ptys + (running ?? 0)
}

/** Ended relays a stop would discard with their uncollected output; 0 when unknown. */
export function countEndedDaemonRelays(result: ListSessionsResult): number {
  const { liveRelays: held, runningRelays: running } = result
  return isRelayCount(held) && isRelayCount(running) && held > running ? held - running : 0
}
