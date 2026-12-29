import { useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { onBotHostCameBack } from '@/lib/bot-host-link-read'
import { botHostTarget } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { createListenerSet } from '#shared/collections/listener-set'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OwnerMessage, OwnerMessageList } from '#shared/owner-messages/owner-message'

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
}

const PENDING: OwnerMessagesSnapshot = { messages: [], pending: true }
const reads = new Map<ExecutionHostId, HostRead>()
const listeners = createListenerSet()
let listenerCount = 0
let snapshot = PENDING
let stop: (() => void) | null = null

function publish(): void {
  const messages: HostedOwnerMessage[] = []
  let pending = false
  for (const [hostId, read] of reads) {
    pending ||= !read.failed && !read.list
    for (const message of read.list?.messages ?? []) {
      messages.push({ hostId, message })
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
  const current = (): boolean => reads.get(hostId) === read
  void callRuntimeRpc<OwnerMessageList>(
    botHostTarget(hostId),
    'ownerMessages.owner.list',
    undefined,
    { background: true }
  )
    .then(
      (list) => {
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
    readHost(hostId, read)
  }
}

const readAll = (): void => reads.forEach((read, hostId) => readHost(hostId, read))

function follow(hostId: ExecutionHostId): void {
  const read: HostRead = { list: null, failed: false, reading: false, again: false }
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

const readHasMessages = (): boolean => snapshot.messages.length > 0

export function useHasOwnerMessages(): boolean {
  return useSyncExternalStore(subscribe, readHasMessages)
}
