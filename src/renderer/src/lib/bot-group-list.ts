// Every host's group list as a hook, apart from bot-group-catalog so tab bars can read it without the store.
import { useSyncExternalStore } from 'react'
import type { BotGroup } from '../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { onBotsChanged } from './bots-changed-window-event'
import { botHostTarget, forEachBotHost } from './bot-hosts'
import {
  publishBotGroups,
  readBotGroups,
  readBotGroupsOnHost,
  subscribeToBotGroupChanges
} from './bot-group-catalog-snapshot'

let watchers = 0
const requests = new Map<ExecutionHostId, Promise<void>>()
const timedOutRequests = new WeakSet<Promise<void>>()
const BOT_GROUP_OPEN_READ_TIMEOUT_MS = 5_000
type OpenRead = {
  result: Promise<readonly BotGroup[] | undefined>
  finish: (groups: readonly BotGroup[] | undefined) => void
}
const openReads = new Map<ExecutionHostId, OpenRead>()

/** Re-reads one host's groups; a slower earlier read never undoes a later one. */
export function refreshBotHostGroups(hostId: ExecutionHostId, signal?: AbortSignal): Promise<void> {
  let publishedGroups: readonly BotGroup[] | undefined
  const read = Promise.resolve()
    .then(async () => {
      const result = await waitForPromiseWithSignal(
        callRuntimeRpc<{ groups: BotGroup[] }>(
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
        publishBotGroups(result.groups, hostId)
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
const subscribeToNothing = (): (() => void) => () => {}

/** Every listed host's groups; while `enabled` is false, none, and nothing is read. */
export function useBotGroups(enabled = true): readonly BotGroup[] {
  const read = enabled ? readBotGroups : readNoGroups
  return useSyncExternalStore(enabled ? watchBotGroups : subscribeToNothing, read, read)
}

const readHasGroup = (): boolean => readBotGroups().length > 0
const readNoGroup = (): boolean => false

/** `useBotGroups(enabled).length > 0`, re-rendering only when that flips. */
export function useHasBotGroup(enabled: boolean): boolean {
  const read = enabled ? readHasGroup : readNoGroup
  return useSyncExternalStore(enabled ? watchBotGroups : subscribeToNothing, read, read)
}
