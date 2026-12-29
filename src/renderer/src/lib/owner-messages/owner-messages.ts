import { useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { OWNER_MESSAGE_LIMITS, type OwnerMessage } from '#shared/owner-messages/owner-message'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { createOwnerMessageHostReads } from './owner-message-host-reads'
import {
  readOwnerMessageHosts,
  readUnreadableOwnerMessageHosts,
  retryOwnerMessageHostListing,
  type OwnerMessageHost
} from './owner-message-hosts'

/** A message with the computer that holds it: ids are per host, so never a bare id. */
export type HostedOwnerMessage = { host: OwnerMessageHost; message: OwnerMessage }
export type OwnerMessageRef = { hostId: ExecutionHostId; id: string }

type OwnerMessagesSnapshot = {
  messages: readonly HostedOwnerMessage[]
  /** Hosts whose latest read failed: what waits there is unknown, never "nothing". */
  failedHosts: readonly OwnerMessageHost[]
  /** Open messages the hosts held back from their list; they appear as earlier ones are cleared. */
  omitted: number
}

const EMPTY: OwnerMessagesSnapshot = { messages: [], failedHosts: [], omitted: 0 }

let snapshot = EMPTY
// A read that started before the clear must not bring them back.
const clearing = new Set<string>()
const listeners = new Set<() => void>()

const refKey = (hostId: ExecutionHostId, id: string): string => `${hostId}\u0000${id}`

const hostReads = createOwnerMessageHostReads({ onChange: publish })

function publish(): void {
  const messages: HostedOwnerMessage[] = []
  const failedHosts: OwnerMessageHost[] = []
  let omitted = 0
  for (const host of readOwnerMessageHosts()) {
    const read = hostReads.reads.get(host.hostId)
    if (read?.failed) {
      failedHosts.push(host)
    }
    omitted += read?.value?.omitted ?? 0
    for (const message of read?.value?.messages ?? []) {
      if (!clearing.has(refKey(host.hostId, message.id))) {
        messages.push({ host, message })
      }
    }
  }
  failedHosts.push(...readUnreadableOwnerMessageHosts())
  messages.sort((a, b) => a.message.createdAt - b.message.createdAt)
  snapshot =
    messages.length === 0 && failedHosts.length === 0 && omitted === 0
      ? EMPTY
      : { messages, failedHosts, omitted }
  for (const listener of listeners) {
    listener()
  }
}

let stopReads: (() => void) | null = null

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!stopReads) {
    hostReads.start()
    window.addEventListener('focus', retryOwnerMessages)
    window.addEventListener('online', retryOwnerMessages)
    stopReads = () => {
      hostReads.stop()
      window.removeEventListener('focus', retryOwnerMessages)
      window.removeEventListener('online', retryOwnerMessages)
    }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopReads?.()
      stopReads = null
      snapshot = EMPTY
    }
  }
}

const readSnapshot = (): OwnerMessagesSnapshot => snapshot
const readHasMessages = (): boolean => snapshot.messages.length > 0

export function useOwnerMessages(): readonly HostedOwnerMessage[] {
  return useSyncExternalStore(subscribe, readSnapshot).messages
}

export function useHasOwnerMessages(): boolean {
  return useSyncExternalStore(subscribe, readHasMessages)
}

/** The computers whose messages could not be read, and how many messages the hosts held back. */
export function useOwnerMessageReadGaps(): Pick<OwnerMessagesSnapshot, 'failedHosts' | 'omitted'> {
  return useSyncExternalStore(subscribe, readSnapshot)
}

/** Reads every computer again, and asks again which servers can be read. */
export function retryOwnerMessages(): void {
  retryOwnerMessageHostListing()
  hostReads.readAll()
}

/** Hides them at once and clears them in one call per computer; a refused clear brings them back. */
export function clearOwnerMessages(refs: readonly OwnerMessageRef[]): void {
  const byHost = new Map<ExecutionHostId, { target: RuntimeClientTarget; ids: string[] }>()
  for (const { hostId, id } of refs) {
    const read = hostReads.reads.get(hostId)
    if (read && !clearing.has(refKey(hostId, id))) {
      clearing.add(refKey(hostId, id))
      const batch = byHost.get(hostId) ?? { target: read.host.target, ids: [] }
      batch.ids.push(id)
      byHost.set(hostId, batch)
    }
  }
  publish()
  for (const [hostId, { target, ids }] of byHost) {
    for (let start = 0; start < ids.length; start += OWNER_MESSAGE_LIMITS.clearBatch) {
      const batch = ids.slice(start, start + OWNER_MESSAGE_LIMITS.clearBatch)
      void callRuntimeRpc(target, 'ownerMessages.owner.clear', {
        messages: batch.map((id) => ({ id }))
      }).then(
        () => settleClear(hostId, batch, true),
        (error: unknown) => {
          console.warn('Failed to clear agent messages:', error)
          settleClear(hostId, batch, false)
        }
      )
    }
  }
}

function settleClear(hostId: ExecutionHostId, ids: readonly string[], cleared: boolean): void {
  ids.forEach((id) => clearing.delete(refKey(hostId, id)))
  if (cleared) {
    hostReads.applyClear(hostId, new Set(ids))
  }
  publish()
  hostReads.readOne(hostId)
}
