import type { DaemonClient } from '../transport/client/daemon-client'
import type { ProviderRelayInfo, ProviderRelayListResult } from './daemon-provider-relay-protocol'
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
  // Only an absent count is an older daemon's; null is invalid (JSON turns NaN into it).
  const { liveRelays: held, runningRelays: running } = result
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

function relayOutputCollected(relay: ProviderRelayInfo): boolean {
  return (
    relay.attached === false &&
    relay.exit != null &&
    relay.outputEnded === true &&
    relay.pendingCount === 0 &&
    Number.isSafeInteger(relay.nextSeq) &&
    Number.isSafeInteger(relay.ackedSeq) &&
    relay.ackedSeq >= relay.nextSeq - 1
  )
}

/**
 * The relays the daemon holds, once an app has taken every line they printed, so stopping their
 * daemon loses none. Chats collect it themselves when they reattach, and ack a line once they have
 * it. Null on any unacked line, a relay still open, a count that doesn't match, or no answer.
 */
export async function listCollectedDaemonRelays(
  client: Pick<DaemonClient, 'request'>,
  listed: ListSessionsResult
): Promise<ProviderRelayInfo[] | null> {
  const held = listed.liveRelays === undefined ? 0 : listed.liveRelays
  if (!isRelayCount(held)) {
    return null
  }
  if (held === 0) {
    return []
  }
  try {
    const { relays } = await client.request<ProviderRelayListResult>('relayList', {})
    return relays.length === held && relays.every(relayOutputCollected) ? relays : null
  } catch {
    return null
  }
}

/** Whether stopping the daemon would lose no output (see `listCollectedDaemonRelays`). */
export async function daemonRelayOutputCollected(
  client: Pick<DaemonClient, 'request'>,
  listed: ListSessionsResult
): Promise<boolean> {
  return (await listCollectedDaemonRelays(client, listed)) !== null
}

/** Ended relays a stop would discard; 0 when unknown. */
export function countEndedDaemonRelays(result: ListSessionsResult): number {
  const { liveRelays: held, runningRelays: running } = result
  return isRelayCount(held) && isRelayCount(running) && held > running ? held - running : 0
}
