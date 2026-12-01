import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'

/**
 * A daemon keeps an ended agent's record (a shared server that idle-stopped) for a day; only a
 * chat agent still running or holding output for its chat is work to wait for.
 */
async function listRelaysByStart(): Promise<
  | {
      close: (relayId: string) => Promise<unknown>
      relays: ProviderRelayInfo[]
      protocolVersion: number
      /** Its exited relays say when their output has all reached the spool. */
      reportsOutputEnded: boolean
      /** A newer Orca's daemon: its agents may be ones this build can't judge. */
      newer: boolean
    }[]
  | null
> {
  const [{ providerRelayRoute }, { providerRelayChannel }, { isNewerDaemonRelayClient }] =
    await Promise.all([
      import('../../provider-relay/provider-relay-route'),
      import('../../provider-relay/provider-relay-channel'),
      import('../../daemon/providers/routing/daemon-newer-protocol-relay-clients')
    ])
  const route = providerRelayRoute()
  if (!route) {
    // No relay route (native Windows): this host keeps no chat agents.
    return []
  }
  // Every daemon start the host can reach, a newer Orca's included; one that can't answer is unknown.
  const listings = await Promise.all(
    (await route.all()).map(async (client) => {
      const channel = providerRelayChannel(client)
      const listed = await channel.list().catch(() => null)
      return (
        listed && {
          close: (id: string) => channel.close(id),
          relays: listed.relays,
          protocolVersion: client.protocolVersion,
          reportsOutputEnded: listed.reportsOutputEnded === true,
          newer: isNewerDaemonRelayClient(client)
        }
      )
    })
  )
  return listings.every((listing) => listing !== null) ? listings : null
}

async function outstanding(): Promise<(info: ProviderRelayInfo) => boolean> {
  const [
    { keptProviderRelayOutstanding, providerRelayAgentReattachable },
    { keptProviderRelayUnread }
  ] = await Promise.all([
    import('../../provider-relay/provider-relay-launch-inventory'),
    import('../../provider-relay/provider-relay-launch-listing')
  ])
  // An agent no integration registered this run (its chats failed to load) may still own unread
  // output a repaired start would replay, so it's kept, never judged finished.
  return (info) =>
    keptProviderRelayOutstanding(info) ||
    // Exited, but its last output may still be reaching the spool (or the daemon can't say).
    info.outputEnded !== true ||
    (keptProviderRelayUnread(info) &&
      (info.agent === null || !providerRelayAgentReattachable(info.agent)))
}

/**
 * Chat agents still running or holding output, by the protocol of the daemon keeping them (a newer
 * Orca's daemon among them); null if one can't say. `settled`: none of this build's daemons' agents
 * still runs or is still draining output, so the answer stands until a record or request changes.
 */
async function tallyOutstandingRelays(): Promise<{
  byProtocol: Map<number, number>
  settled: boolean
} | null> {
  const [starts, isOutstanding] = await Promise.all([listRelaysByStart(), outstanding()])
  if (!starts) {
    return null
  }
  const byProtocol = new Map<number, number>()
  let settled = true
  for (const start of starts) {
    const count = start.newer ? start.relays.length : start.relays.filter(isOutstanding).length
    if (count > 0) {
      byProtocol.set(start.protocolVersion, (byProtocol.get(start.protocolVersion) ?? 0) + count)
    }
    // A daemon that can't say when output ends changes its records only by expiring them.
    settled &&=
      start.newer ||
      start.relays.every(
        (info) => info.exit !== null && (info.outputEnded === true || !start.reportsOutputEnded)
      )
  }
  return { byProtocol, settled }
}

export async function outstandingRelaysByProtocol(): Promise<Map<number, number> | null> {
  return (await tallyOutstandingRelays())?.byProtocol ?? null
}

const total = (byProtocol: ReadonlyMap<number, number>): number =>
  [...byProtocol.values()].reduce((sum, count) => sum + count, 0)

/** Chat agents still running or holding output, across every daemon start; null if one can't say. */
export async function countOutstandingRelays(): Promise<number | null> {
  const byProtocol = await outstandingRelaysByProtocol()
  return byProtocol ? total(byProtocol) : null
}

/** The same count, and whether it can only change with a record or a relay request. */
export async function countSettledOutstandingRelays(): Promise<{
  count: number
  settled: boolean
} | null> {
  const tally = await tallyOutstandingRelays()
  return tally && { count: total(tally.byProtocol), settled: tally.settled }
}

/** Closes admitted at once; each also frees its record's files in the daemon. */
const CLOSE_CONCURRENCY = 8

/** Ends the records of agents that are done (nothing running, no output for a chat). */
export async function closeFinishedRelays(): Promise<void> {
  const [starts, isOutstanding] = await Promise.all([listRelaysByStart(), outstanding()])
  const finished = (starts ?? [])
    .filter((start) => !start.newer)
    .flatMap((start) =>
      start.relays.filter((info) => !isOutstanding(info)).map((info) => ({ start, info }))
    )
  await mapWithConcurrency(finished, CLOSE_CONCURRENCY, ({ start, info }) =>
    start.close(info.relayId).catch(() => {})
  )
}
