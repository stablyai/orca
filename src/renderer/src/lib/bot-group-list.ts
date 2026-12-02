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
const BOT_GROUP_OPEN_READ_TIMEOUT_MS = 5_000

/** Re-reads one host's groups; a slower earlier read never undoes a later one. */
export function refreshBotHostGroups(hostId: ExecutionHostId, signal?: AbortSignal): Promise<void> {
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
      }
    })
    .finally(() => {
      if (requests.get(hostId) === read) {
        requests.delete(hostId)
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

/** Resolve the room against the host's list, joining any read already in flight. */
export async function readBotGroupsForOpen(
  hostId: ExecutionHostId
): Promise<readonly BotGroup[] | undefined> {
  const pending = requests.get(hostId)
  const cached = readBotGroupsOnHost(hostId)
  if (!pending && cached) {
    return cached
  }
  const signal = AbortSignal.timeout(BOT_GROUP_OPEN_READ_TIMEOUT_MS)
  let read = pending ?? refreshBotHostGroups(hostId, signal)
  while (!signal.aborted) {
    await waitForPromiseWithSignal(read, signal).catch(() => undefined)
    const newer = requests.get(hostId)
    if (!newer || newer === read) {
      break
    }
    read = newer
  }
  return readBotGroupsOnHost(hostId)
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
