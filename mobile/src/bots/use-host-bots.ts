import { useEffect, useMemo, useRef, useState } from 'react'
import { BOTS_CREATE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import { shownHostBotListings, type HostBotListing } from './host-bot-listing'
import { hostBotsKey } from './host-bots-read'
import {
  ALL_FACTS,
  NO_FACTS,
  readHostBotListing,
  type ListingFacts,
  type ListingTarget
} from './host-bot-listing-read'
import { HOST_REFRESH_FALLBACK_MS } from '../worktree/execution-hosts/host-worktree-refresh'
import { useKeptServerBotListings } from './use-kept-server-bot-listings'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { createHostCountTimers } from './host-bot-count-timers'
import { createFailedReadRetries } from './host-bot-failed-read-retries'
import { useKeptByKey } from '../hooks/use-kept-by-key'

const NO_LISTINGS: readonly HostBotListing[] = []

type BotListingReads = {
  /** Reads the listed hosts' listings, or every host's; without `threads`, each keeps its last
   *  thread links, and without either, its last side chats and others' work. */
  read: (hostIds?: readonly ExecutionHostId[], facts?: ListingFacts) => void
  /** Reads again the hosts whose last read listed their bots but not their groups. */
  readUnreadGroups: () => void
  stop: () => void
}

/** One host's listing is read once at a time: asked again while a read is out, it reads once more
 *  after, so the answer postdates the ask without reads piling up behind each other. */
function startBotListingReads(args: {
  hosts: readonly ListingTarget[]
  setListings: (update: (previous: readonly HostBotListing[]) => readonly HostBotListing[]) => void
  setGroupsUnread: (unread: boolean) => void
}): BotListingReads {
  const { hosts, setListings, setGroupsUnread } = args
  // Each host with a read out, and whether it was asked again meanwhile.
  const askedAgain = new Map<ExecutionHostId, boolean>()
  // Each host whose threads' facts, and whose own-work facts, the next read owes.
  const threadsOwed = new Set<ExecutionHostId>()
  const ownWorkOwed = new Set<ExecutionHostId>()
  const groupsUnread = new Set<ExecutionHostId>()
  // Each host's read at its next Needs you change, which nothing else announces.
  const countTimers = createHostCountTimers((host: ListingTarget) => void readHost(host, NO_FACTS))
  let stopped = false
  const apply = (
    hostId: ExecutionHostId,
    listing: HostBotListing | null,
    threads: boolean
  ): void => {
    // A failed read keeps the host's last listing, and a failed groups read its last groups, so
    // neither flashes back into folders. Hosts this read doesn't cover keep theirs: a server that
    // went down lists its last read, dimmed. A read without threads keeps the last threads' facts.
    if (listing?.kind === 'read-failed') {
      setListings((previous) =>
        previous.some((entry) => entry.hostId === hostId) ? previous : [...previous, listing]
      )
    } else if (listing) {
      setListings((previous) => {
        const last = previous.find((entry) => entry.hostId === hostId)
        const kept = listing.kind === 'listed' && last && last.kind === 'listed' ? last : null
        const groups =
          kept && listing.kind === 'listed' && !listing.groups ? kept.groups : undefined
        // A read without own work, or whose own-work read failed, keeps the last: a failed refresh
        // never falls back to counting everyone's work.
        const keepOwnWork = kept && listing.kind === 'listed' && !listing.ownChats
        const threadFacts = {
          ...(kept && !threads && kept.links ? { links: kept.links } : {}),
          ...(keepOwnWork && kept.ownChats ? { ownChats: kept.ownChats } : {}),
          ...(keepOwnWork && kept.othersWork ? { othersWork: kept.othersWork } : {})
        }
        return [
          ...previous.filter((entry) => entry.hostId !== hostId),
          { ...listing, ...threadFacts, ...(groups ? { groups } : {}) }
        ]
      })
    }
    if (listing?.kind === 'listed' && !listing.groups) {
      groupsUnread.add(hostId)
    } else {
      groupsUnread.delete(hostId)
    }
    setGroupsUnread(groupsUnread.size > 0)
  }
  const retries = createFailedReadRetries((host: ListingTarget) => void readHost(host, ALL_FACTS))
  const readHost = async (host: ListingTarget, facts: ListingFacts): Promise<void> => {
    if (facts.threads) {
      threadsOwed.add(host.hostId)
    }
    if (facts.ownWork) {
      ownWorkOwed.add(host.hostId)
    }
    if (askedAgain.has(host.hostId)) {
      askedAgain.set(host.hostId, true)
      return
    }
    do {
      askedAgain.set(host.hostId, false)
      const withThreads = threadsOwed.delete(host.hostId)
      const withOwnWork = ownWorkOwed.delete(host.hostId)
      const listing = await readHostBotListing(host, host.hostId !== LOCAL_EXECUTION_HOST_ID, {
        threads: withThreads,
        ownWork: withOwnWork
      }).catch(() => null)
      if (stopped) {
        return
      }
      apply(host.hostId, listing, withThreads)
      // A failed or unlisted read drops the timer; the read that follows a reconnect sets it again.
      countTimers.readAfter(host, listing?.kind === 'listed' ? listing : null)
      retries.readAfter(host, listing?.kind === 'read-failed')
    } while (askedAgain.get(host.hostId))
    askedAgain.delete(host.hostId)
  }
  const read = (only?: readonly ExecutionHostId[], facts: ListingFacts = ALL_FACTS): void => {
    for (const host of hosts) {
      if (!only || only.includes(host.hostId)) {
        void readHost(host, facts)
      }
    }
  }
  return {
    read,
    readUnreadGroups: () => read([...groupsUnread]),
    stop: () => {
      stopped = true
      countTimers.stop()
      retries.stop()
    }
  }
}

/** Each host's bots for its list: the paired host's, and every relayed server's, as `shownHostBotListings` keeps them. */
export function useHostBots(args: {
  client: RpcClient | null
  /** The paired host's route id; each host's bots are kept under it for every screen. */
  pairedHostId: string | undefined
  connState: ConnectionState
  hostCapabilities: readonly string[]
  hostLabel: string
  serverHosts: readonly MobileRelayHost[]
  /** Names every row, so it changes when a workspace or folder comes or goes, as a bot or its work may have. */
  rowsKey: string
  /** Changes on a reconnect and the foreground: every host re-reads. */
  changeKey: number
  /** Changes on the paired host's botsChanged, which speaks for its own bots: only it re-reads. */
  pairedChangeKey: number
  /** Changes with `pairedChangeKey` when that change may touch its bots' chats or threads: only
   *  then does it re-read their thread links and side chats. */
  pairedThreadsKey?: number
  /** Changes with `pairedChangeKey` when that change may move whose work is whose (chats, threads or
   *  workers): only then does it re-read `bots.chats.own`. */
  pairedOwnWorkKey?: number
}): readonly HostBotListing[] {
  const t = useMobileTranslation()
  const {
    client,
    pairedHostId,
    connState,
    hostCapabilities,
    hostLabel,
    serverHosts,
    rowsKey,
    changeKey,
    pairedChangeKey,
    pairedThreadsKey = 0,
    pairedOwnWorkKey = pairedThreadsKey
  } = args
  const [listings, setListings] = useState<readonly HostBotListing[]>(NO_LISTINGS)
  // Another paired computer's screen starts from nothing; a disconnect keeps the last read.
  const [listedFor, setListedFor] = useState(pairedHostId)
  if (listedFor !== pairedHostId) {
    setListedFor(pairedHostId)
    setListings(NO_LISTINGS)
  }
  const [groupsUnread, setGroupsUnread] = useState(false)
  const [groupsRetry, setGroupsRetry] = useState(0)
  const reads = useRef<BotListingReads | null>(null)
  const readyServers = serverHosts.filter((host) => host.relay === 'ready')
  const serversKey = readyServers
    .map((host) => `${host.hostId}\n${host.label}\n${host.installationId ?? ''}`)
    .join('\n')
  // serversKey stands for the ready servers, whose array changes on every health update.
  const keptServers = useKeptByKey(serversKey, readyServers)
  const targets = useMemo((): { local: ListingTarget | null; servers: ListingTarget[] } => {
    if (!client || !pairedHostId || connState !== 'connected') {
      return { local: null, servers: [] }
    }
    const local: ListingTarget = {
      hostId: LOCAL_EXECUTION_HOST_ID,
      hostLabel,
      client,
      key: hostBotsKey(pairedHostId),
      // Its own build decides (bots.create.v1, read with its bots); nothing relays it.
      relaysCreate: true
    }
    const relaysCreate = hostCapabilities.includes(BOTS_CREATE_RUNTIME_CAPABILITY)
    const servers = keptServers.flatMap((host) => {
      const scoped = rpcClientForExecutionHost(client, hostCapabilities, host.hostId)
      return scoped
        ? [
            {
              hostId: host.hostId,
              hostLabel: host.label,
              client: scoped,
              key: hostBotsKey(pairedHostId, host.hostId),
              relaysCreate,
              ...(host.installationId ? { installationId: host.installationId } : {})
            }
          ]
        : []
    })
    return { local, servers }
  }, [client, pairedHostId, connState, hostCapabilities, hostLabel, keptServers])

  // New targets start their own reads; a late answer from the old ones is dropped.
  useEffect(() => {
    const hosts = [...(targets.local ? [targets.local] : []), ...targets.servers]
    setGroupsUnread(false)
    if (hosts.length === 0) {
      return
    }
    const started = startBotListingReads({
      hosts,
      setListings,
      setGroupsUnread
    })
    reads.current = started
    return () => {
      started.stop()
      reads.current = null
    }
  }, [targets])

  useEffect(() => {
    reads.current?.read()
  }, [targets, rowsKey, changeKey])

  const readPairedChange = useRef({
    change: pairedChangeKey,
    threads: pairedThreadsKey,
    ownWork: pairedOwnWorkKey
  })
  useEffect(() => {
    const last = readPairedChange.current
    if (last.change === pairedChangeKey) {
      return
    }
    readPairedChange.current = {
      change: pairedChangeKey,
      threads: pairedThreadsKey,
      ownWork: pairedOwnWorkKey
    }
    reads.current?.read([LOCAL_EXECUTION_HOST_ID], {
      threads: last.threads !== pairedThreadsKey,
      ownWork: last.ownWork !== pairedOwnWorkKey
    })
  }, [pairedChangeKey, pairedThreadsKey, pairedOwnWorkKey])

  // A failed groups read is read again on its own, with no change to wait for.
  useEffect(() => {
    if (!groupsUnread) {
      return
    }
    const retry = setTimeout(() => {
      setGroupsRetry((count) => count + 1)
      reads.current?.readUnreadGroups()
    }, HOST_REFRESH_FALLBACK_MS)
    return () => clearTimeout(retry)
  }, [groupsUnread, groupsRetry])

  useKeptServerBotListings({ pairedHostId, serverHosts, listings, setListings })

  return useMemo(() => shownHostBotListings(listings, serverHosts, t), [listings, serverHosts, t])
}
