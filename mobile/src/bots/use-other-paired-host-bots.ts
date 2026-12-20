import { useEffect, useMemo, useState } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import { useRpcClientContext } from '../transport/connection/client-context'
import { toForeignPairedBotHostId } from './foreign-paired-bot-host-id'
import * as botQueries from './host-bot-listing-query'
import type { ListedHostBots } from './host-bot-listing'
import type { ListingTarget } from './host-bot-listing-read'
import { hostBotsKey } from './host-bots-read'

const NO_FOREIGN_LISTINGS: readonly ListedHostBots[] = []

/**
 * Reads bots from every other directly paired host connected in this app so a single-host screen
 * or sidebar always shows bots across ALL paired machines, even when one host does not relay
 * another.
 */
export function useOtherPairedHostBotListings(args: {
  currentPairedHostId: string | undefined
  paused?: boolean
}): readonly ListedHostBots[] {
  const { currentPairedHostId, paused = false } = args
  const clients = useRpcClientContext()
  const queryClient = useQueryClient()
  const [clientTick, setClientTick] = useState(0)
  const [hostNames, setHostNames] = useState<ReadonlyMap<string, string>>(
    () => new Map((peekHosts() ?? []).map((host) => [host.id, host.name]))
  )

  useEffect(() => clients.subscribeAllHosts(() => setClientTick((n) => n + 1)), [clients])

  useEffect(() => {
    let active = true
    void loadHosts().then((hosts) => {
      if (active) {
        setHostNames(new Map(hosts.map((host) => [host.id, host.name])))
      }
    })
    return () => {
      active = false
    }
  }, [currentPairedHostId])

  const otherClients = useMemo(() => {
    void clientTick
    if (!currentPairedHostId || paused) {
      return []
    }
    return clients.getAllClients().filter((entry) => entry.hostId !== currentPairedHostId)
  }, [clients, clientTick, currentPairedHostId, paused])

  const targets: {
    pairedHostId: string
    foreignHostId: ReturnType<typeof toForeignPairedBotHostId>
    target: ListingTarget
  }[] = useMemo(
    () =>
      otherClients.map((entry) => {
        const foreignHostId = toForeignPairedBotHostId(entry.hostId)
        const hostLabel = hostNames.get(entry.hostId) ?? entry.hostId
        return {
          pairedHostId: entry.hostId,
          foreignHostId,
          target: {
            // Keep RPC query target local to the foreign paired client so `botsChanged` refreshes it.
            hostId: LOCAL_EXECUTION_HOST_ID,
            hostLabel,
            client: entry.client!,
            key: hostBotsKey(entry.hostId)
          }
        }
      }),
    [otherClients, hostNames]
  )

  const queries = useMemo(
    () =>
      targets.map(({ pairedHostId, target }) =>
        botQueries.listingOptions(target.client, pairedHostId, target, !paused)
      ),
    [targets, paused]
  )

  const { listings, deadlines } = useQueries({
    queries,
    subscribed: !paused,
    combine(results) {
      const out: ListedHostBots[] = []
      const nextDeadlines = results.map((result, i) =>
        botQueries.deadlineFor(queries[i]!.queryKey, result)
      )
      for (let i = 0; i < results.length; i += 1) {
        const listing = results[i]?.data?.listing
        if (listing?.kind === 'listed' && listing.createRefusal !== 'bots-off') {
          out.push({
            ...listing,
            // Preserve foreign host identity & label on the listing.
            hostId: targets[i]!.foreignHostId,
            hostLabel: targets[i]!.target.hostLabel,
            view: listing.view ?? DEFAULT_BOT_SIDEBAR_VIEW
          })
        }
      }
      return {
        listings: out.length === 0 ? NO_FOREIGN_LISTINGS : out,
        deadlines: nextDeadlines
      }
    }
  })

  const [scheduleTimers] = useState(() => botQueries.botTimers(queryClient))
  useEffect(() => {
    scheduleTimers(paused ? [] : deadlines)
  }, [scheduleTimers, paused, deadlines])
  useEffect(() => () => scheduleTimers([]), [scheduleTimers])

  return listings
}
