// The open messages agents wrote for their owner on each of the owner's computers, one read shared by the
// inbox and its dot.
import { useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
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
}

const EMPTY: OwnerMessagesSnapshot = { messages: [], failedHosts: [] }

let snapshot = EMPTY
// Cleared here, not yet confirmed: a read that started earlier must not bring them back.
const clearing = new Set<string>()
const listeners = new Set<() => void>()

const refKey = (hostId: ExecutionHostId, id: string): string => `${hostId}\u0000${id}`

const hostReads = createOwnerMessageHostReads({ onChange: publish })

function publish(): void {
  const messages: HostedOwnerMessage[] = []
  const failedHosts: OwnerMessageHost[] = []
  for (const host of readOwnerMessageHosts()) {
    const read = hostReads.reads.get(host.hostId)
    if (read?.failed) {
      failedHosts.push(host)
    }
    for (const message of read?.value?.messages ?? []) {
      if (!clearing.has(refKey(host.hostId, message.id))) {
        messages.push({ host, message })
      }
    }
  }
  failedHosts.push(...readUnreadableOwnerMessageHosts())
  messages.sort((a, b) => a.message.createdAt - b.message.createdAt)
  snapshot = messages.length === 0 && failedHosts.length === 0 ? EMPTY : { messages, failedHosts }
  for (const listener of listeners) {
    listener()
  }
}

let stopReads: (() => void) | null = null
const readOnReturn = (): void => hostReads.readAll()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (stopReads) {
    hostReads.readAll()
  } else {
    hostReads.start()
    // A notice sent while this window reloaded or was offline is not sent again.
    window.addEventListener('focus', readOnReturn)
    window.addEventListener('online', readOnReturn)
    stopReads = () => {
      hostReads.stop()
      window.removeEventListener('focus', readOnReturn)
      window.removeEventListener('online', readOnReturn)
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

export function useOwnerMessages(): readonly HostedOwnerMessage[] {
  return useSyncExternalStore(subscribe, readSnapshot).messages
}

/** The computers whose messages could not be read. */
export function useOwnerMessageReadFailures(): readonly OwnerMessageHost[] {
  return useSyncExternalStore(subscribe, readSnapshot).failedHosts
}

/** Reads every computer again, as after a failed read. */
export function retryOwnerMessages(): void {
  retryOwnerMessageHostListing()
  hostReads.readAll()
}

/** Hides them at once, each cleared on the computer that holds it; a refused clear brings its message back. */
export function clearOwnerMessages(refs: readonly OwnerMessageRef[]): void {
  // A message already being cleared is not cleared twice: two answers could disagree.
  const fresh = refs.filter(({ hostId, id }) => !clearing.has(refKey(hostId, id)))
  fresh.forEach(({ hostId, id }) => clearing.add(refKey(hostId, id)))
  publish()
  for (const { hostId, id } of fresh) {
    const read = hostReads.reads.get(hostId)
    if (!read) {
      clearing.delete(refKey(hostId, id))
      continue
    }
    // A question names the wording the owner saw, so a newer one is not set aside unread.
    const revision = read.value?.messages.find((message) => message.id === id)?.revision
    void callRuntimeRpc(read.host.target, 'ownerMessages.owner.clear', { id, revision }).then(
      () => settleClear(hostId, id, true),
      (error: unknown) => {
        console.warn('Failed to clear an agent message:', error)
        settleClear(hostId, id, false)
      }
    )
  }
}

function settleClear(hostId: ExecutionHostId, id: string, cleared: boolean): void {
  clearing.delete(refKey(hostId, id))
  const read = hostReads.reads.get(hostId)
  if (cleared && read?.value) {
    read.value = { messages: read.value.messages.filter((message) => message.id !== id) }
  }
  publish()
  // A read still out from before the clear is dropped for this one.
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
    throw new Error('This computer is no longer connected.')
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
  settleClear(hostId, question.id, true)
}
