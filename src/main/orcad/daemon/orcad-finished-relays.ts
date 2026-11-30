import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'

/**
 * A daemon keeps an ended agent's record (a shared server that idle-stopped) for a day; only a
 * chat agent still running or holding output for its chat is work to wait for.
 */
async function listRelaysByStart(): Promise<
  { close: (relayId: string) => Promise<unknown>; relays: ProviderRelayInfo[] }[] | null
> {
  const [{ providerRelayRoute }, { providerRelayChannel }] = await Promise.all([
    import('../../provider-relay/provider-relay-route'),
    import('../../provider-relay/provider-relay-channel')
  ])
  const route = providerRelayRoute()
  if (!route) {
    return null
  }
  const listings = await Promise.all(
    (await route.all()).map(async (client) => {
      const channel = providerRelayChannel(client)
      const listed = await channel.list().catch(() => null)
      return listed && { close: (id: string) => channel.close(id), relays: listed.relays }
    })
  )
  return listings.every((listing) => listing !== null) ? listings : null
}

async function outstanding(): Promise<(info: ProviderRelayInfo) => boolean> {
  const { keptProviderRelayOutstanding } =
    await import('../../provider-relay/provider-relay-launch-inventory')
  return keptProviderRelayOutstanding
}

/**
 * Whether any daemon start reports a chat agent running, from its session census reply (no relay
 * rows); null when a start can't say (one from before that count).
 */
export async function anyRelayRunning(): Promise<boolean | null> {
  const { providerRelayRoute } = await import('../../provider-relay/provider-relay-route')
  const route = providerRelayRoute()
  if (!route) {
    return null
  }
  const counts = await Promise.all(
    (await route.all()).map((client) =>
      client
        .request<{ runningRelays?: number }>('listSessions', undefined)
        .then((reply) => (typeof reply.runningRelays === 'number' ? reply.runningRelays : null))
        .catch(() => null)
    )
  )
  if (counts.some((count) => count !== null && count > 0)) {
    return true
  }
  return counts.every((count) => count === 0) ? false : null
}

/** Chat agents still running or holding output, across every daemon start; null if one can't say. */
export async function countOutstandingRelays(): Promise<number | null> {
  const [starts, isOutstanding] = await Promise.all([listRelaysByStart(), outstanding()])
  return starts
    ? starts.reduce((sum, start) => sum + start.relays.filter(isOutstanding).length, 0)
    : null
}

/** Ends the records of agents that are done (nothing running, no output for a chat). */
export async function closeFinishedRelays(): Promise<void> {
  const [starts, isOutstanding] = await Promise.all([listRelaysByStart(), outstanding()])
  await Promise.allSettled(
    (starts ?? []).flatMap((start) =>
      start.relays.filter((info) => !isOutstanding(info)).map((info) => start.close(info.relayId))
    )
  )
}
