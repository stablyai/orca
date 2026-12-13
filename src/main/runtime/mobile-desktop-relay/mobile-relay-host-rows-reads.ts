import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import type { ServerRowsMode, ServerWorktreeRows } from './mobile-relay-host-catalog'
import type { DescribedRelayHost } from './mobile-relay-host-descriptions'
import {
  RelayHostRowsAnnouncer,
  relayHostRowsSources,
  type RowNoticeGate
} from './mobile-relay-host-rows-announcer'
import { withinFetchBound } from './mobile-relay-server-project-catalogs'
import { SERVER_FETCH_TIMEOUT_MS } from './server-worktree-fetch'

type RowReadOptions = {
  hosts: MobileDesktopRelayHosts
  serverRows: ServerWorktreeRows
}

/**
 * Refreshes a server's rows for a phone's read. While a read waits out its floor, the rows held
 * answer at once; the read still runs after the floor.
 */
export async function refreshRelayedRows(
  { serverRows }: Pick<RowReadOptions, 'serverRows'>,
  announcer: RelayHostRowsAnnouncer | null,
  host: DescribedRelayHost,
  mode: ServerRowsMode,
  retryTooLarge?: boolean
): Promise<MobileDesktopRelayListing | void> {
  const deferred = serverRows.reads?.deferred(host.environmentId) === true
  const refreshing = serverRows.refresh(host.environmentId, host, mode, retryTooLarge)
  if (deferred) {
    void refreshing.catch(() => undefined)
    // A watch opened now still announces its ready; the notice goes out after the floor's read.
    announcer?.refreshed(host.environmentId)
    return
  }
  const refreshedListing = await withinFetchBound(refreshing, SERVER_FETCH_TIMEOUT_MS)
  announcer?.refreshed(host.environmentId)
  return refreshedListing
}

/**
 * Row notices for phones, held while a server's reads wait out a floor: a phone told then would only
 * re-read held rows. The notice goes out once the rows read after the floor are stored.
 */
export function announceRowChanges(
  { hosts, serverRows }: RowReadOptions,
  changed: (hostId: `runtime:${string}`) => void
): { announcer: RelayHostRowsAnnouncer; dispose: () => void } {
  const sources = { ...relayHostRowsSources(hosts), noticeGate: floorNoticeGate(serverRows) }
  const announcer = new RelayHostRowsAnnouncer(sources, changed)
  // A removed, re-paired or unreachable server starts its reads over: no floor, and a refusal is probed again.
  const stops = [
    hosts.onEnvironmentRetired((environmentId) => serverRows.reads?.forget(environmentId)),
    hosts.onStatusChanged((contact) => {
      if (contact && !contact.inContact) {
        serverRows.reads?.forget(contact.environmentId)
      }
    })
  ]
  const dispose = (): void => {
    for (const stop of stops) {
      stop()
    }
    announcer.dispose()
  }
  return { announcer, dispose }
}

function floorNoticeGate(serverRows: ServerWorktreeRows): RowNoticeGate {
  // Servers whose notice waits on the read after their floor, and whether another came meanwhile.
  const waiting = new Map<string, boolean>()
  return (environmentId, exact, announce, again) => {
    if (waiting.has(environmentId)) {
      waiting.set(environmentId, true)
      return
    }
    const { reads } = serverRows
    if (!reads?.deferred(environmentId)) {
      announce()
      return
    }
    waiting.set(environmentId, false)
    const fetched = reads.afterNextFetch(environmentId)
    const mode = exact ? 'exact' : 'coarse'
    const refreshing = serverRows.refresh(environmentId, undefined, mode).catch(() => {})
    // Whichever ends first: a refresh can outlast its first fetch, or have no read left to send.
    void Promise.race([fetched, refreshing]).then(() => {
      const heardAgain = waiting.get(environmentId)
      waiting.delete(environmentId)
      announce()
      if (heardAgain) {
        again()
      }
    })
  }
}
