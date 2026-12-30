import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { onBotHostCameBack } from '@/lib/bot-host-link-read'
import { botHostTarget } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { createListenerSet } from '#shared/collections/listener-set'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  OWNER_MESSAGE_LIMITS,
  type OwnerMessage,
  type OwnerMessageList
} from '#shared/owner-messages/owner-message'

export type HostedOwnerMessage = { hostId: ExecutionHostId; message: OwnerMessage }

type OwnerMessagesSnapshot = {
  messages: readonly HostedOwnerMessage[]
  pending: boolean
}

type HostRead = {
  list: OwnerMessageList | null
  failed: boolean
  reading: boolean
  again: boolean
  stale: boolean
}

const PENDING: OwnerMessagesSnapshot = { messages: [], pending: true }
const reads = new Map<ExecutionHostId, HostRead>()
const clearing = new Set<string>()
const listeners = createListenerSet()
let listenerCount = 0
let snapshot = PENDING
let stop: (() => void) | null = null

const refKey = (hostId: ExecutionHostId, id: string): string => `${hostId}\u0000${id}`

function publish(): void {
  const messages: HostedOwnerMessage[] = []
  let pending = false
  for (const [hostId, read] of reads) {
    pending ||= !read.failed && !read.list
    for (const message of read.list?.messages ?? []) {
      if (!clearing.has(refKey(hostId, message.id))) {
        messages.push({ hostId, message })
      }
    }
  }
  messages.sort((a, b) => a.message.createdAt - b.message.createdAt)
  snapshot = { messages, pending }
  listeners.notify()
}

function readHost(hostId: ExecutionHostId, read: HostRead): void {
  if (read.reading) {
    read.again = true
    return
  }
  read.reading = true
  read.again = false
  read.stale = false
  const current = (): boolean => reads.get(hostId) === read
  void callRuntimeRpc<OwnerMessageList>(
    botHostTarget(hostId),
    'ownerMessages.owner.list',
    undefined,
    { background: true }
  )
    .then(
      (list) => {
        if (read.stale) {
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

function follow(hostId: ExecutionHostId): void {
  const read: HostRead = { list: null, failed: false, reading: false, again: false, stale: false }
  reads.set(hostId, read)
  readHost(hostId, read)
}

function start(): () => void {
  const stops = [
    onBotsChanged(rereadHost, undefined, { kinds: ['ownerMessages'] }),
    onBotHostCameBack(rereadHost)
  ]
  window.addEventListener('focus', readAll)
  window.addEventListener('online', readAll)
  follow(LOCAL_EXECUTION_HOST_ID)
  return () => {
    stops.forEach((stopOne) => stopOne())
    window.removeEventListener('focus', readAll)
    window.removeEventListener('online', readAll)
    reads.clear()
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
        // Nobody listens any more: publishing now would turn the pending snapshot into an empty one.
        if (!read) {
          return
        }
        if (cleared && read.list) {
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
