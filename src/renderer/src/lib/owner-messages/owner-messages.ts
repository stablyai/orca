import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  isBotHostListingHydrated,
  readBotHostIds,
  readBotHostState,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { botHostHasCapability } from '@/lib/bot-host-capability'
import { botHostGeneration, onBotHostCameBack } from '@/lib/bot-host-link-read'
import { botHostTarget } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { createListenerSet } from '#shared/collections/listener-set'
import { reuseEqualJson } from '#shared/reuse-equal-json'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  OWNER_MESSAGE_LIMITS,
  type OwnerMessage,
  type OwnerMessageList
} from '#shared/owner-messages/owner-message'
import { OWNER_MESSAGES_RUNTIME_CAPABILITY } from '#shared/owner-messages/owner-messages-runtime-capability'
import { isRuntimeHostContactRevoked } from '#shared/remote-runtime/host-status/runtime-host-status'

export type HostedOwnerMessage = { hostId: ExecutionHostId; message: OwnerMessage }

type OwnerMessagesSnapshot = {
  messages: readonly HostedOwnerMessage[]
  failedHosts: readonly ExecutionHostId[]
  omitted: number
  pending: boolean
}

type HostRead = {
  list: OwnerMessageList | null
  failed: boolean
  reading: boolean
  again: boolean
  stale: boolean
}

const SETTLE_MS = 10_000
const PENDING: OwnerMessagesSnapshot = { messages: [], failedHosts: [], omitted: 0, pending: true }
const reads = new Map<ExecutionHostId, HostRead>()
const clearing = new Set<string>()
const forcedCheckAt = new Map<ExecutionHostId, number>()
const listeners = createListenerSet()
let listenerCount = 0
let unreadable: readonly ExecutionHostId[] = []
let snapshot = PENDING
let settledByTime = false
let stop: (() => void) | null = null

const refKey = (hostId: ExecutionHostId, id: string): string => `${hostId}\u0000${id}`

function listingSettled(): boolean {
  if (settledByTime) {
    return true
  }
  if (!isBotHostListingHydrated()) {
    return false
  }
  const statuses = readRuntimeStatuses()
  return (useAppStore.getState().runtimeEnvironments ?? []).every(({ id }) => {
    const entry = statuses.get(id)
    return entry !== undefined && (entry.checkedAt > 0 || isRuntimeHostContactRevoked(entry))
  })
}

function publish(): void {
  const messages: HostedOwnerMessage[] = []
  const failedHosts = [...unreadable]
  let omitted = 0
  let pending = !listingSettled()
  for (const [hostId, read] of reads) {
    if (read.failed) {
      failedHosts.push(hostId)
    }
    pending ||= !read.failed && !read.list
    omitted += read.list?.omitted ?? 0
    for (const message of read.list?.messages ?? []) {
      if (!clearing.has(refKey(hostId, message.id))) {
        messages.push({ hostId, message })
      }
    }
  }
  messages.sort((a, b) => a.message.createdAt - b.message.createdAt)
  const next = reuseEqualJson(snapshot, { messages, failedHosts, omitted, pending })
  if (next !== snapshot) {
    snapshot = next
    listeners.notify()
  }
}

function readHost(hostId: ExecutionHostId, read: HostRead): void {
  if (read.reading) {
    read.again = true
    return
  }
  read.reading = true
  read.again = false
  read.stale = false
  const generation = botHostGeneration(hostId)
  const current = (): boolean => reads.get(hostId) === read
  void callRuntimeRpc<OwnerMessageList>(
    botHostTarget(hostId),
    'ownerMessages.owner.list',
    undefined,
    { background: true }
  )
    .then(
      (list) => {
        if (read.stale || generation !== botHostGeneration(hostId)) {
          read.again = true
          return
        }
        read.list = list
        read.failed = false
      },
      (error: unknown) => {
        if (current()) {
          console.warn(`Failed to read agent messages on ${hostId}:`, error)
          read.failed = true
        }
      }
    )
    .finally(() => {
      read.reading = false
      if (current()) {
        publish()
        if (read.again) {
          readHost(hostId, read)
        }
      }
    })
}

function rereadHost(hostId: ExecutionHostId): void {
  const read = reads.get(hostId)
  if (read) {
    read.stale = read.reading
    readHost(hostId, read)
  }
}

const readAll = (): void => reads.forEach((read, hostId) => readHost(hostId, read))

function follow(): void {
  const statuses = readRuntimeStatuses()
  const live = new Set<ExecutionHostId>()
  const down: ExecutionHostId[] = []
  for (const hostId of readBotHostIds()) {
    if (
      isSharedBotHost(hostId) ||
      !botHostHasCapability(hostId, OWNER_MESSAGES_RUNTIME_CAPABILITY, statuses)
    ) {
      continue
    }
    if (readBotHostState(hostId) === 'live') {
      live.add(hostId)
    } else {
      down.push(hostId)
    }
  }
  unreadable = down
  for (const hostId of reads.keys()) {
    if (!live.has(hostId)) {
      reads.delete(hostId)
    }
  }
  for (const hostId of live) {
    if (!reads.has(hostId)) {
      const read: HostRead = {
        list: null,
        failed: false,
        reading: false,
        again: false,
        stale: false
      }
      reads.set(hostId, read)
      readHost(hostId, read)
    }
  }
  publish()
}

function start(): () => void {
  const timer = setTimeout(() => {
    settledByTime = true
    publish()
  }, SETTLE_MS)
  const stops = [
    subscribeToBotChanges(follow),
    subscribeAppStoreKeys(['runtimeEnvironments', 'runtimeStatusByEnvironmentId'], follow),
    onBotsChanged(rereadHost, undefined, { kinds: ['ownerMessages'] }),
    onBotHostCameBack(rereadHost)
  ]
  window.addEventListener('focus', readAll)
  window.addEventListener('online', readAll)
  follow()
  return () => {
    clearTimeout(timer)
    stops.forEach((stopOne) => stopOne())
    window.removeEventListener('focus', readAll)
    window.removeEventListener('online', readAll)
    reads.clear()
    settledByTime = false
    snapshot = PENDING
  }
}

function subscribe(listener: () => void): () => void {
  const unsubscribe = listeners.subscribe(listener)
  listenerCount += 1
  stop ??= start()
  return () => {
    unsubscribe()
    listenerCount -= 1
    if (listenerCount === 0) {
      stop?.()
      stop = null
    }
  }
}

const readSnapshot = (): OwnerMessagesSnapshot => snapshot
const readHasMessages = (): boolean => snapshot.messages.length > 0

export function useOwnerMessages(): OwnerMessagesSnapshot {
  return useSyncExternalStore(subscribe, readSnapshot)
}

export function useHasOwnerMessages(): boolean {
  return useSyncExternalStore(subscribe, readHasMessages)
}

export function retryOwnerMessages(): void {
  for (const [hostId, read] of reads) {
    if (read.failed) {
      readHost(hostId, read)
    }
  }
  const now = Date.now()
  for (const hostId of unreadable) {
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind === 'runtime' && now - (forcedCheckAt.get(hostId) ?? 0) >= SETTLE_MS) {
      forcedCheckAt.set(hostId, now)
      void useAppStore
        .getState()
        .refreshRuntimeEnvironmentStatus(parsed.environmentId, undefined, { force: true })
    }
  }
}

export function clearOwnerMessages(refs: readonly { hostId: ExecutionHostId; id: string }[]): void {
  const byHost = new Map<ExecutionHostId, string[]>()
  for (const { hostId, id } of refs) {
    if (reads.has(hostId) && !clearing.has(refKey(hostId, id))) {
      clearing.add(refKey(hostId, id))
      byHost.set(hostId, [...(byHost.get(hostId) ?? []), id])
    }
  }
  publish()
  const { clearBatch } = OWNER_MESSAGE_LIMITS
  for (const [hostId, ids] of byHost) {
    for (let at = 0; at < ids.length; at += clearBatch) {
      const batch = ids.slice(at, at + clearBatch)
      const settle = (cleared: boolean): void => {
        batch.forEach((id) => clearing.delete(refKey(hostId, id)))
        const read = reads.get(hostId)
        if (cleared && read?.list) {
          const gone = new Set(batch)
          read.list = { ...read.list, messages: read.list.messages.filter((m) => !gone.has(m.id)) }
        }
        publish()
        rereadHost(hostId)
      }
      callRuntimeRpc(botHostTarget(hostId), 'ownerMessages.owner.clear', {
        messages: batch.map((id) => ({ id }))
      }).then(
        () => settle(true),
        (error: unknown) => {
          const gone =
            error instanceof Error && 'code' in error && error.code === 'owner_message_not_found'
          if (!gone) {
            console.warn('Failed to clear agent messages:', error)
            toast.error(
              translate(
                'activityInbox.messagesClearFailed',
                'Could not clear agent messages. They are back in Activity.'
              )
            )
          }
          settle(gone)
        }
      )
    }
  }
}
