import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { createHostCountTimers } from './host-bot-count-timers'
import { createFailedReadRetries } from './host-bot-failed-read-retries'
import { mergeHostBotListing, type HostBotListing } from './host-bot-listing'
import {
  ALL_FACTS,
  NO_FACTS,
  readHostBotListing,
  type ListingFacts,
  type ListingTarget
} from './host-bot-listing-read'

export type HostBotFirstReadOutcome = 'retrying' | 'failed' | 'answered'
export type BotListingReads = {
  read: (hostIds?: readonly ExecutionHostId[], facts?: ListingFacts) => void
  retry: (outcomes: ReadonlyMap<string, HostBotFirstReadOutcome>) => void
  readUnreadGroups: () => void
  stop: () => void
}
const NO_HOST_IDS: ReadonlySet<ExecutionHostId> = new Set()

export function readyBotServers(
  stored: readonly MobileRelayHost[],
  confirmed: readonly MobileRelayHost[] | null | undefined
): MobileRelayHost[] {
  // Null means discovery has yet to confirm any persisted server on this connection.
  return (confirmed === undefined ? stored : (confirmed ?? [])).filter(
    (host) => host.relay === 'ready'
  )
}

export const firstReadOutcomeKey = (
  pairedHostId: string,
  hostId: ExecutionHostId,
  installationId?: string
): string => `${pairedHostId}\n${hostId}\n${installationId ?? ''}`

export function retainFirstReadOutcomes(
  previous: ReadonlyMap<string, HostBotFirstReadOutcome>,
  activeKeys: ReadonlySet<string>
): ReadonlyMap<string, HostBotFirstReadOutcome> {
  if (previous.size === 0) {
    return previous
  }
  const next = new Map<string, HostBotFirstReadOutcome>()
  for (const [key, outcome] of previous) {
    if (activeKeys.has(key)) {
      next.set(key, outcome)
    }
  }
  return next.size === previous.size ? previous : next
}

export function withFirstReadOutcome(
  previous: ReadonlyMap<string, HostBotFirstReadOutcome>,
  key: string,
  outcome: HostBotFirstReadOutcome
): ReadonlyMap<string, HostBotFirstReadOutcome> {
  const current = previous.get(key)
  // Once a target answered on this connection, a later refresh failure never regresses it.
  if (current === 'answered' || current === outcome) {
    return previous
  }
  return new Map(previous).set(key, outcome)
}

export function summarizeFirstReadProgress(args: {
  pairedHostId: string | undefined
  connected: boolean
  paused: boolean
  targets: readonly ListingTarget[]
  outcomes: ReadonlyMap<string, HostBotFirstReadOutcome>
  confirmedServerHosts: readonly MobileRelayHost[] | null | undefined
  hydratedServerIds: ReadonlySet<ExecutionHostId>
  listings: readonly HostBotListing[]
}): { failedHostIds: ReadonlySet<ExecutionHostId>; pending: boolean } {
  if (!args.pairedHostId || !args.connected) {
    return { failedHostIds: NO_HOST_IDS, pending: false }
  }
  const failedHostIds = new Set<ExecutionHostId>()
  let targetPending = false
  for (const target of args.targets) {
    const outcome = args.outcomes.get(
      firstReadOutcomeKey(args.pairedHostId, target.hostId, target.installationId)
    )
    if (outcome === 'failed') {
      failedHostIds.add(target.hostId)
    } else if (!args.paused && (outcome === undefined || outcome === 'retrying')) {
      targetPending = true
    }
  }
  const unhydratedDown =
    !args.paused &&
    args.confirmedServerHosts != null &&
    args.confirmedServerHosts.some(
      (host) =>
        host.relay !== 'ready' &&
        host.relay !== 'update-needed' &&
        !args.hydratedServerIds.has(host.hostId) &&
        !args.listings.some(
          (l) =>
            l.hostId === host.hostId &&
            l.kind === 'listed' &&
            l.installationId === host.installationId
        )
    )
  return { failedHostIds, pending: targetPending || unhydratedDown }
}

/** One host's listing is read once at a time; coalesces repeat asks and tracks first-read outcomes. */
export function startBotListingReads(args: {
  pairedHostId: string
  hosts: readonly ListingTarget[]
  isAnswered: (outcomeKey: string) => boolean
  setListings: (update: (previous: readonly HostBotListing[]) => readonly HostBotListing[]) => void
  setGroupsUnread: (unread: boolean) => void
  onOutcome: (outcomeKey: string, outcome: HostBotFirstReadOutcome) => void
  readListing?: typeof readHostBotListing
}): BotListingReads {
  const { pairedHostId, hosts, isAnswered, setListings, setGroupsUnread, onOutcome } = args
  const readListing = args.readListing ?? readHostBotListing
  const askedAgain = new Map<ExecutionHostId, boolean>()
  const threadsOwed = new Set<ExecutionHostId>()
  const ownWorkOwed = new Set<ExecutionHostId>()
  const groupsUnread = new Set<ExecutionHostId>()
  const answeredKeys = new Set<string>()
  const countTimers = createHostCountTimers((host: ListingTarget) => void readHost(host, NO_FACTS))
  const retries = createFailedReadRetries((host: ListingTarget) => void readHost(host, ALL_FACTS))
  let stopped = false

  const apply = (hostId: ExecutionHostId, listing: HostBotListing | null, threads: boolean) => {
    // Keep failures out of listings so a late disk seed can still land.
    if (listing && listing.kind !== 'read-failed') {
      setListings((previous) => mergeHostBotListing(previous, hostId, listing, threads))
    }
    if (listing?.kind === 'listed' && !listing.groups) {
      groupsUnread.add(hostId)
    } else {
      groupsUnread.delete(hostId)
    }
    setGroupsUnread(groupsUnread.size > 0)
  }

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
      const listing = await readListing(host, host.hostId !== LOCAL_EXECUTION_HOST_ID, {
        threads: withThreads,
        ownWork: withOwnWork
      }).catch(() => null)
      if (stopped) {
        return
      }
      const outcomeKey = firstReadOutcomeKey(pairedHostId, host.hostId, host.installationId)
      const answered = listing?.kind === 'listed' || listing?.kind === 'update-needed'
      const alreadyAnswered = answered || answeredKeys.has(outcomeKey) || isAnswered(outcomeKey)
      if (answered) {
        answeredKeys.add(outcomeKey)
      }
      apply(host.hostId, listing, withThreads)
      countTimers.readAfter(host, listing?.kind === 'listed' ? listing : null)
      const retrying = retries.readAfter(host, !alreadyAnswered)
      if (answered) {
        onOutcome(outcomeKey, 'answered')
      } else if (!alreadyAnswered) {
        onOutcome(outcomeKey, retrying ? 'retrying' : 'failed')
      }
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
  const retry: BotListingReads['retry'] = (outcomes) => {
    for (const host of hosts) {
      const key = firstReadOutcomeKey(pairedHostId, host.hostId, host.installationId)
      const outcome = outcomes.get(key)
      if ((outcome === 'failed' || outcome === 'retrying') && !answeredKeys.has(key)) {
        onOutcome(key, 'retrying')
        void readHost(host, ALL_FACTS)
      }
    }
  }
  return {
    read,
    retry,
    readUnreadGroups: () => read([...groupsUnread]),
    stop: () => {
      stopped = true
      countTimers.stop()
      retries.stop()
    }
  }
}
