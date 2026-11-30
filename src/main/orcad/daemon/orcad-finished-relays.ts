import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'

/**
 * A daemon keeps an ended agent's record (a shared server that idle-stopped) for a day; only a
 * chat agent still running or holding output for its chat is work to wait for.
 */
async function listRelaysByStart(): Promise<
  | {
      close: (relayId: string) => Promise<unknown>
      relays: ProviderRelayInfo[]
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

/** Chat agents still running or holding output, across every daemon start; null if one can't say. */
export async function countOutstandingRelays(): Promise<number | null> {
  const [starts, isOutstanding] = await Promise.all([listRelaysByStart(), outstanding()])
  return starts
    ? starts.reduce(
        (sum, start) =>
          sum + (start.newer ? start.relays.length : start.relays.filter(isOutstanding).length),
        0
      )
    : null
}

/** Ends the records of agents that are done (nothing running, no output for a chat). */
export async function closeFinishedRelays(): Promise<void> {
  const [starts, isOutstanding] = await Promise.all([listRelaysByStart(), outstanding()])
  await Promise.allSettled(
    (starts ?? [])
      .filter((start) => !start.newer)
      .flatMap((start) =>
        start.relays.filter((info) => !isOutstanding(info)).map((info) => start.close(info.relayId))
      )
  )
}
