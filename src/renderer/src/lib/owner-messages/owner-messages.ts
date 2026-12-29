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

export type HostedOwnerMessage = { host: OwnerMessageHost; message: OwnerMessage }
export type OwnerMessageRef = { hostId: ExecutionHostId; id: string }

type OwnerMessagesSnapshot = {
  messages: readonly HostedOwnerMessage[]
  failedHosts: readonly OwnerMessageHost[]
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
    window.addEventListener('focus', hostReads.readAll)
    window.addEventListener('online', hostReads.readAll)
    stopReads = () => {
      hostReads.stop()
      window.removeEventListener('focus', hostReads.readAll)
      window.removeEventListener('online', hostReads.readAll)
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

export function useOwnerMessageReadGaps(): Pick<OwnerMessagesSnapshot, 'failedHosts' | 'omitted'> {
  return useSyncExternalStore(subscribe, readSnapshot)
}

export function retryOwnerMessages(): void {
  retryOwnerMessageHostListing()
  hostReads.readAll()
}

export function clearOwnerMessages(refs: readonly OwnerMessageRef[]): void {
  const byHost = new Map<
    ExecutionHostId,
    { target: RuntimeClientTarget; messages: { id: string; revision: number }[] }
  >()
  for (const { hostId, id } of refs) {
    const read = hostReads.reads.get(hostId)
    const revision = read?.value?.messages.find((message) => message.id === id)?.revision
    if (read && revision !== undefined && !clearing.has(refKey(hostId, id))) {
      clearing.add(refKey(hostId, id))
      const batch = byHost.get(hostId) ?? { target: read.host.target, messages: [] }
      batch.messages.push({ id, revision })
      byHost.set(hostId, batch)
    }
  }
  publish()
  for (const [hostId, { target, messages }] of byHost) {
    for (let start = 0; start < messages.length; start += OWNER_MESSAGE_LIMITS.clearBatch) {
      const sent = messages.slice(start, start + OWNER_MESSAGE_LIMITS.clearBatch)
      const batch = sent.map(({ id }) => id)
      void callRuntimeRpc(target, 'ownerMessages.owner.clear', { messages: sent }).then(
        () => settleClear(hostId, batch, true),
        (error: unknown) => {
          const alreadyCleared =
            error instanceof Error && 'code' in error && error.code === 'owner_message_not_found'
          if (!alreadyCleared) {
            console.warn('Failed to clear agent messages:', error)
          }
          settleClear(hostId, batch, alreadyCleared)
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

/** Sends the owner's answer to the wording they read, on the computer that holds the question. Taken,
 *  the question leaves the list; refused, it stays, and a reworded one is read again. */
export async function answerOwnerQuestion(
  hostId: ExecutionHostId,
  question: OwnerMessage,
  text: string
): Promise<void> {
  const read = hostReads.reads.get(hostId)
  if (!read) {
    throw Object.assign(new Error('This computer is no longer connected.'), {
      code: 'host_disconnected'
    })
  }
  try {
    await callRuntimeRpc(read.host.target, 'ownerMessages.owner.answer', {
      id: question.id,
      revision: question.revision,
      text
    })
  } catch (error) {
    hostReads.readOne(hostId)
    throw error
  }
  clearing.add(refKey(hostId, question.id))
  publish()
  settleClear(hostId, [question.id], true)
}
