// Every host's group list as a hook, apart from bot-group-catalog so tab bars can read it without the store.
import type { RpcResultByMethod } from '../../../shared/rpc-contract/rpc-result-by-method'
import { useSyncExternalStore } from 'react'
import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { settleAllOrThrowFirst } from '../../../shared/concurrency/map-with-concurrency'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { onBotsChanged } from './bots-changed-window-event'
import { botHostTarget, callBotRpc, forEachBotHost } from './bot-hosts'
import {
  publishBotGroups,
  readBotGroupOfferGenerationEpoch,
  readBotGroups,
  readBotGroupsOnHost,
  readKnownBotGroupOfferGeneration,
  recordBotGroupOfferGeneration,
  subscribeToBotGroupChanges
} from './bot-group-catalog-snapshot'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

let watchers = 0
const requests = new Map<ExecutionHostId, Promise<void>>()
const timedOutRequests = new WeakSet<Promise<void>>()
const BOT_GROUP_OPEN_READ_TIMEOUT_MS = 5_000
type OpenRead = {
  result: Promise<readonly BotGroup[] | undefined>
  finish: (groups: readonly BotGroup[] | undefined) => void
}
const openReads = new Map<ExecutionHostId, OpenRead>()
type SidebarOrders = Map<string, BotGroup['sidebarOrder']>
// Per host, the places being saved: as dropped, and as the host last confirmed them.
const pendingOrders = new Map<
  ExecutionHostId,
  { drops: number; shown: SidebarOrders; saved: SidebarOrders }
>()

export { readKnownBotGroupOfferGeneration }

const generationLookups = new Map<string, Promise<number | null>>()

/** Fetches a single offer's generation when the bulk list was truncated and omitted it.
 *  Returns null when a newer bulk list landed in flight and the reply was discarded as stale. */
export function resolveBotGroupOfferGeneration(
  hostId: ExecutionHostId,
  offerId: string
): Promise<number | null> {
  const key = `${hostId}:${offerId}`
  const existing = generationLookups.get(key)
  if (existing) {
    return existing
  }
  const startedEpoch = readBotGroupOfferGenerationEpoch(hostId)
  const request = callRuntimeRpc<RpcResultByMethod['bots.groups.offerGeneration']>(
    botHostTarget(hostId),
    'bots.groups.offerGeneration',
    { offerId }
  )
    .then((result) =>
      recordBotGroupOfferGeneration(hostId, offerId, result.generation, startedEpoch)
        ? result.generation
        : null
    )
    .finally(() => {
      generationLookups.delete(key)
    })
  generationLookups.set(key, request)
  return request
}

/** Re-reads one host's groups; a slower earlier read never undoes a later one. */
export function refreshBotHostGroups(hostId: ExecutionHostId, signal?: AbortSignal): Promise<void> {
  let publishedGroups: readonly BotGroup[] | undefined
  const read = Promise.resolve()
    .then(async () => {
      const startedEpoch = readBotGroupOfferGenerationEpoch(hostId)
      const result = await waitForPromiseWithSignal(
        callRuntimeRpc<RpcResultByMethod['bots.groups.list']>(
          botHostTarget(hostId),
          'bots.groups.list',
          {},
          {
            signal
          }
        ),
        signal
      )
      if (requests.get(hostId) === read) {
        const nextGroups = withOrders(result.groups, pendingOrders.get(hostId)?.shown)
        // Only apply generation fields when no single-offer lookup or newer publish changed them in flight.
        if (readBotGroupOfferGenerationEpoch(hostId) === startedEpoch) {
          publishBotGroups(
            nextGroups,
            hostId,
            result.offerGenerations ?? {},
            result.offerGenerationsTruncated === true
          )
        } else {
          publishBotGroups(nextGroups, hostId)
        }
        publishedGroups = readBotGroupsOnHost(hostId)
      }
    })
    .finally(() => {
      if (requests.get(hostId) === read) {
        requests.delete(hostId)
        openReads.get(hostId)?.finish(publishedGroups)
      }
    })
  requests.set(hostId, read)
  return read
}

function withOrders(
  groups: readonly BotGroup[],
  orders: SidebarOrders | undefined
): readonly BotGroup[] {
  return orders
    ? groups.map((group) =>
        orders.has(group.id) ? { ...group, sidebarOrder: orders.get(group.id) } : group
      )
    : groups
}

function publishOrders(hostId: ExecutionHostId, orders: SidebarOrders): void {
  const groups = readBotGroupsOnHost(hostId)
  if (groups) {
    publishBotGroups(withOrders(groups, orders), hostId)
  }
}

/** Saves dropped groups' places. Shown at once, so a drop made before this one lands builds on it. */
export async function reorderBotGroups(
  hostId: ExecutionHostId,
  dropped: ReadonlyMap<string, number>
): Promise<void> {
  const pending = pendingOrders.get(hostId) ?? { drops: 0, shown: new Map(), saved: new Map() }
  pendingOrders.set(hostId, pending)
  pending.drops += 1
  for (const { id, sidebarOrder } of readBotGroupsOnHost(hostId) ?? []) {
    if (dropped.has(id) && !pending.saved.has(id)) {
      pending.saved.set(id, sidebarOrder)
    }
  }
  dropped.forEach((sidebarOrder, id) => pending.shown.set(id, sidebarOrder))
  publishOrders(hostId, pending.shown)
  try {
    await settleAllOrThrowFirst(
      [...dropped].map(async ([groupId, sidebarOrder]) => {
        await callBotRpc({ hostId }, 'bots.groups.reorder', { groupId, sidebarOrder })
        pending.saved.set(groupId, sidebarOrder)
      })
    )
  } finally {
    pending.drops -= 1
    if (pending.drops === 0) {
      pendingOrders.delete(hostId)
      publishOrders(hostId, pending.saved)
      // Replaces any read sent before the last write landed.
      void refreshBotHostGroups(hostId).catch(console.error)
    }
  }
}

/** Re-reads every listed host's groups. */
export async function refreshBotGroups(joinPending = false): Promise<void> {
  await forEachBotHost(({ hostId }) =>
    ((joinPending && requests.get(hostId)) || refreshBotHostGroups(hostId)).catch(console.error)
  )
}

/** Re-reads the host's group list for a room lookup, joining any read already in flight. */
export function readBotGroupsForOpen(
  hostId: ExecutionHostId,
  callerSignal?: AbortSignal
): Promise<readonly BotGroup[] | undefined> {
  if (callerSignal?.aborted) {
    return Promise.resolve(undefined)
  }
  const shared = readBotGroupsForOpenShared(hostId)
  return callerSignal
    ? waitForPromiseWithSignal(shared, callerSignal).catch(() => undefined)
    : shared
}

function readBotGroupsForOpenShared(
  hostId: ExecutionHostId
): Promise<readonly BotGroup[] | undefined> {
  const opening = openReads.get(hostId)
  if (opening) {
    return opening.result
  }
  const pendingRead = requests.get(hostId)
  const joinPending = pendingRead !== undefined && !timedOutRequests.has(pendingRead)
  const signal = AbortSignal.timeout(BOT_GROUP_OPEN_READ_TIMEOUT_MS)
  // The newest read can settle before the request that was pending when the user clicked.
  const { promise, resolve } = Promise.withResolvers<readonly BotGroup[] | undefined>()
  const entry: OpenRead = {
    result: waitForPromiseWithSignal(promise, signal)
      .catch(() => {
        const currentPending = requests.get(hostId)
        if (currentPending && signal.aborted) {
          timedOutRequests.add(currentPending)
        }
        return undefined
      })
      .finally(() => {
        if (openReads.get(hostId) === entry) {
          openReads.delete(hostId)
        }
      }),
    finish: resolve
  }
  openReads.set(hostId, entry)
  if (!joinPending) {
    void refreshBotHostGroups(hostId, signal).catch(() => undefined)
  }
  return entry.result
}

let stopListening: (() => void) | null = null
/** Keeps the group lists read and current while the listener is subscribed. */
export function watchBotGroups(listener: () => void): () => void {
  if (watchers++ === 0) {
    stopListening = onBotsChanged(refresh, undefined, { kinds: ['groups', 'bot'] })
    void refreshBotGroups(true)
  }
  const stop = subscribeToBotGroupChanges(listener)
  return () => {
    stop()
    if (--watchers === 0) {
      stopListening?.()
      stopListening = null
    }
  }
}
function refresh(hostId: ExecutionHostId): void {
  void refreshBotHostGroups(hostId).catch(console.error)
}
const NO_GROUPS: readonly BotGroup[] = []
const readNoGroups = (): readonly BotGroup[] => NO_GROUPS

// A chat hidden by <Activity> unsubscribes and is shown again without re-rendering, so each subscribe re-checks the list.
function watchBotGroupsFromNow(listener: () => void): () => void {
  const stop = watchBotGroups(listener)
  listener()
  return stop
}

/** Every listed host's groups; while `enabled` is false, none, and nothing is read. */
export function useBotGroups(enabled = true): readonly BotGroup[] {
  const read = enabled ? readBotGroups : readNoGroups
  return useSyncExternalStore(enabled ? watchBotGroupsFromNow : subscribeToNothing, read, read)
}
