import { useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQueries, useQueryClient } from '@tanstack/react-query'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import { useRpcClientContext } from '../transport/connection/client-context'
import { toForeignPairedBotHostId } from './foreign-paired-bot-host-id'
import * as botQueries from './host-bot-listing-query'
import { botsOfflineWord, type ListedHostBots } from './host-bot-listing'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { recomputeOn } from '../hooks/recompute-on'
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
  const t = useMobileTranslation()
  const [clientTick, setClientTick] = useState(0)
  const [stateTick, setStateTick] = useState(0)
  const [hostNames, setHostNames] = useState<ReadonlyMap<string, string>>(
    () => new Map((peekHosts() ?? []).map((host) => [host.id, host.name]))
  )

  useEffect(() => clients.subscribeAllHosts(() => setClientTick((n) => n + 1)), [clients])

  const otherClients = useMemo(() => {
    return recomputeOn([clientTick], () =>
      !currentPairedHostId || paused
        ? []
        : clients.getAllClients().filter((entry) => entry.hostId !== currentPairedHostId)
    )
  }, [clients, clientTick, currentPairedHostId, paused])

  useEffect(() => {
    if (otherClients.length === 0) {
      return
    }
    let active = true
    void loadHosts()
      .then((hosts) => {
        if (active) {
          setHostNames(new Map(hosts.map((host) => [host.id, host.name])))
        }
      })
      .catch(() => {
        // The listings still use each host's id when its saved label is unavailable.
      })
    return () => {
      active = false
    }
  }, [otherClients])

  useEffect(() => {
    const unsubscribes = otherClients.map(({ hostId }) =>
      clients.subscribeHostState(hostId, () => setStateTick((value) => value + 1))
    )
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe()
      }
    }
  }, [clients, otherClients])

  const targets: {
    pairedHostId: string
    foreignHostId: ReturnType<typeof toForeignPairedBotHostId>
    connected: boolean
    target: ListingTarget
  }[] = useMemo(
    () =>
      recomputeOn([stateTick], () =>
        otherClients.map((entry) => {
          const foreignHostId = toForeignPairedBotHostId(entry.hostId)
          const hostLabel = hostNames.get(entry.hostId) ?? entry.hostId
          return {
            pairedHostId: entry.hostId,
            foreignHostId,
            connected: entry.client.getState() === 'connected',
            target: {
              // Keep RPC query target local to the foreign paired client so `botsChanged` refreshes it.
              hostId: LOCAL_EXECUTION_HOST_ID,
              hostLabel,
              client: entry.client,
              key: hostBotsKey(entry.hostId)
            }
          }
        })
      ),
    [otherClients, hostNames, stateTick]
  )

  const queries = useMemo(
    () =>
      targets.map(({ pairedHostId, target, connected }) => ({
        ...botQueries.listingOptions(target.client, pairedHostId, target, !paused && connected),
        placeholderData: keepPreviousData
      })),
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
            ...(targets[i]!.connected ? {} : { offline: botsOfflineWord(t) }),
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
