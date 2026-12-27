// Share reads per desktop across its host list and open server workspaces to avoid multiplying poll load.

import { useCallback, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { readViewBase } from '../../query/host-read-client'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  subscribeSharedClientEvents,
  type SharedClientEvent
} from '../../transport/connection/shared-client-events'
import { relayHostsListRead } from './server-workspace-operations'
import {
  readDirectPairingInstallations,
  type DirectPairingFilter
} from './direct-pairing-installations-read'

const NO_DIRECT_PAIRINGS: DirectPairingFilter = { installationIds: new Set() }

function matchesDirectPairingHost(
  filter: DirectPairingFilter,
  host: Pick<MobileRelayHost, 'installationId' | 'runtimeId'>
): boolean {
  const installationId = host.installationId
  if (installationId === undefined) {
    return false
  }
  if (filter.pairings === undefined) {
    return filter.installationIds.has(installationId)
  }
  return filter.pairings.some(
    (pairing) =>
      pairing.installationId === installationId &&
      (pairing.runtimeId === undefined ||
        host.runtimeId === undefined ||
        pairing.runtimeId === host.runtimeId ||
        (pairing.staleRuntimeIds?.includes(host.runtimeId) ?? false))
  )
}

function sameDirectPairingFilter(a: DirectPairingFilter, b: DirectPairingFilter): boolean {
  if (
    a.installationIds.size !== b.installationIds.size ||
    ![...a.installationIds].every((id) => b.installationIds.has(id))
  ) {
    return false
  }
  if (a.pairings === undefined || b.pairings === undefined) {
    return a.pairings === b.pairings
  }
  return JSON.stringify(a.pairings) === JSON.stringify(b.pairings)
}
import { subscribeToNothing } from '../../../../src/shared/collections/subscribe-to-nothing'

// Count polling cadence from the last completed read.
const RELAY_HOSTS_POLL_MS = 3000
// With relayHostsChanged heard on a live stream, the poll only backs up a lost notice.
const RELAY_HOSTS_BACKSTOP_POLL_MS = 60_000

export type RelayHostsFeed = {
  /** `pushed`: the desktop publishes relayHostsChanged, so the feed may wait for it instead of polling. */
  subscribe: (listener: () => void, pushed: boolean) => () => void
  /** Hears published snapshots without driving polling or changing push-event mode. */
  observe: (listener: () => void) => () => void
  /** Without servers this phone pairs with directly: lists show those under that pairing alone. */
  getSnapshot: () => readonly MobileRelayHost[] | null
  /** Every relayed server, so a workspace already open under one keeps its route. */
  getAllSnapshot: () => readonly MobileRelayHost[] | null
  /** `getAllSnapshot`, but kept while the paired computer is away, until a new list is read. */
  getLastReadSnapshot: () => readonly MobileRelayHost[] | null
  /** How often, and when last, a server turned ready since an earlier list. */
  getServerReturns: (hostId: string) => { count: number; at: number } | undefined
  /** Answers from the snapshot while the desktop's notices keep it current; reads otherwise. */
  read: () => Promise<readonly MobileRelayHost[] | null>
  /** `read`, with servers this phone also pairs with directly, for rows an open route resolves. */
  readAll: () => Promise<readonly MobileRelayHost[] | null>
}

const feeds = new WeakMap<RpcClient, RelayHostsFeed>()

function createFeed(client: RpcClient): RelayHostsFeed {
  let snapshot: readonly MobileRelayHost[] | null = null
  // Installations (and runtime identities when available) this phone pairs with directly; `listed` is `snapshot` without matches.
  let direct: DirectPairingFilter = NO_DIRECT_PAIRINGS
  let listed: readonly MobileRelayHost[] | null = null
  let lastRead: readonly MobileRelayHost[] | null = null
  const returns = new Map<string, { count: number; at: number }>()
  let inFlight: Promise<readonly MobileRelayHost[] | null> | null = null
  let lastReadAt = Number.NEGATIVE_INFINITY
  // Bumped on every drop, so a read from an earlier connection never lands.
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  // Each listener with whether its desktop publishes relayHostsChanged.
  const listeners = new Map<() => void, boolean>()
  const observers = new Set<() => void>()
  let stopEvents: (() => void) | null = null
  let streamLive = false
  // The last read failed, or a notice came during it, so its answer may already be old.
  let lastReadDoubtful = false
  let changedDuringRead = false
  // A read went out after this feed joined the event stream, so a notice for any later change will come.
  let readSinceJoining = false

  // The desktop will tell this feed when its snapshot goes out of date.
  const current = (): boolean =>
    stopEvents !== null &&
    streamLive &&
    snapshot !== null &&
    !lastReadDoubtful &&
    Number.isFinite(lastReadAt)

  const publish = (
    next: readonly MobileRelayHost[] | null,
    nextDirect: DirectPairingFilter = direct
  ): void => {
    // Why: an unchanged poll keeps its identity, so readers do not re-render every tick.
    const sameDirect = sameDirectPairingFilter(nextDirect, direct)
    if (sameDirect && JSON.stringify(next) === JSON.stringify(snapshot)) {
      return
    }
    for (const host of lastRead ? (next ?? []) : []) {
      const before = lastRead?.find((entry) => entry.hostId === host.hostId)
      if (host.relay === 'ready' && before?.relay !== 'ready') {
        const count = (returns.get(host.hostId)?.count ?? 0) + 1
        returns.set(host.hostId, { count, at: Date.now() })
      }
    }
    lastRead = next ?? lastRead
    snapshot = next
    direct = nextDirect
    listed = next?.filter((host) => !matchesDirectPairingHost(nextDirect, host)) ?? null
    for (const listener of listeners.keys()) {
      listener()
    }
    for (const observer of Array.from(observers)) {
      if (observers.has(observer)) {
        observer()
      }
    }
  }
  const stopTimer = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const schedule = (): void => {
    stopTimer()
    if (listeners.size === 0 || client.getState() !== 'connected') {
      return
    }
    const pollMs = current() ? RELAY_HOSTS_BACKSTOP_POLL_MS : RELAY_HOSTS_POLL_MS
    const delay = lastReadAt + pollMs - Date.now()
    if (delay <= 0) {
      tick()
      return
    }
    timer = setTimeout(tick, delay)
  }
  const tick = (): void => {
    timer = null
    if (AppState.currentState === 'active') {
      // The poll (or backstop) always asks the desktop, even while the snapshot is current.
      void refresh()
      return
    }
    timer = setTimeout(tick, RELAY_HOSTS_POLL_MS)
  }
  const fetchHosts = async (readGeneration: number): Promise<readonly MobileRelayHost[] | null> => {
    try {
      const [reply, paired] = await Promise.all([
        relayHostsListRead.request(client),
        readDirectPairingInstallations(client)
      ])
      const answer = relayHostsListRead.interpret(reply)
      if (!answer.accepted || readGeneration !== generation) {
        return null
      }
      // A server this phone pairs with directly is listed under that pairing alone, so its
      // workspaces, drafts and alerts keep one host whether or not the desktop is awake.
      publish(answer.value, paired)
      return listed
    } catch {
      return null
    }
  }
  // A read that landed within a poll interval is as fresh as the poll would make it.
  const fresh = (): boolean =>
    snapshot !== null && !lastReadDoubtful && Date.now() - lastReadAt < RELAY_HOSTS_POLL_MS
  const read = (): Promise<readonly MobileRelayHost[] | null> =>
    inFlight === null && (current() || fresh()) ? Promise.resolve(listed) : refresh()
  const refresh = (): Promise<readonly MobileRelayHost[] | null> => {
    if (inFlight) {
      return inFlight
    }
    const readGeneration = generation
    changedDuringRead = false
    readSinceJoining = stopEvents !== null
    inFlight = fetchHosts(readGeneration).then((hosts) => {
      if (readGeneration === generation) {
        inFlight = null
        lastReadDoubtful = hosts === null || changedDuringRead
        // Schedule after completion so reads slower than the interval still get a next poll.
        lastReadAt = changedDuringRead ? Number.NEGATIVE_INFINITY : Date.now()
        schedule()
      }
      return hosts
    })
    return inFlight
  }

  // The list may have changed since the last read: read again as soon as the page is active.
  const changed = (): void => {
    if (inFlight) {
      changedDuringRead = true
      return
    }
    lastReadAt = Number.NEGATIVE_INFINITY
    schedule()
  }
  const onEvent = (event: SharedClientEvent): void => {
    if (event.type === 'ready') {
      streamLive = true
      // A stream live before this feed joined covers reads sent since; any other ready may follow missed notices.
      if (!('joined' in event) || !readSinceJoining) {
        changed()
      } else {
        schedule()
      }
    } else if (event.type === 'end' || event.type === 'error') {
      // The shared stream opens again by itself; until its ready, poll as an older desktop.
      streamLive = false
      schedule()
    } else if (event.type === 'relayHostsChanged') {
      changed()
    }
  }
  // Only while a listener's desktop publishes the notice: older desktops keep the plain poll.
  const syncEvents = (): void => {
    const wanted = [...listeners.values()].includes(true)
    if (wanted && !stopEvents) {
      readSinceJoining = false
      stopEvents = subscribeSharedClientEvents(client, onEvent)
    } else if (!wanted && stopEvents) {
      stopEvents()
      stopEvents = null
      streamLive = false
    }
  }

  client.onStateChange((state) => {
    if (state !== 'connected') {
      generation += 1
      inFlight = null
      lastReadAt = Number.NEGATIVE_INFINITY
      streamLive = false
      publish(null)
    }
    schedule()
  })
  return {
    subscribe: (listener, pushedByDesktop) => {
      listeners.set(listener, pushedByDesktop)
      syncEvents()
      schedule()
      return () => {
        listeners.delete(listener)
        syncEvents()
        if (listeners.size === 0) {
          stopTimer()
        }
      }
    },
    observe: (listener) => {
      observers.add(listener)
      return () => {
        observers.delete(listener)
      }
    },
    getSnapshot: () => listed,
    getAllSnapshot: () => snapshot,
    getLastReadSnapshot: () => lastRead,
    getServerReturns: (hostId) => returns.get(hostId),
    read,
    // A failed read answers null, never the previous list.
    readAll: () => read().then((hosts) => (hosts === null ? null : snapshot))
  }
}

export function relayHostsFeed(client: RpcClient): RelayHostsFeed {
  // A query's fail-fast view shares the feed its connection's screens already hold.
  const owner = readViewBase(client)
  let feed = feeds.get(owner)
  if (!feed) {
    feed = createFeed(owner)
    feeds.set(owner, feed)
  }
  return feed
}

/** `all` keeps servers this phone also pairs with directly, for resolving a route already open. */
export function useRelayHosts(
  client: RpcClient | null,
  hostCapabilities: readonly string[],
  scope: 'listed' | 'all' = 'listed'
): readonly MobileRelayHost[] | null {
  const feed = client ? relayHostsFeed(client) : null
  const pushed = hostCapabilities.includes(MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY)
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener, pushed) : subscribeToNothing()),
    [feed, pushed]
  )
  const readHosts = () => (scope === 'all' ? feed?.getAllSnapshot() : feed?.getSnapshot()) ?? null
  return useSyncExternalStore(subscribe, readHosts, readHosts)
}
