// The open messages agents on this computer wrote for their owner, one read shared by the inbox and its dot.
import { useSyncExternalStore } from 'react'
import { ownBotHost } from '@/lib/bot-hosts'
import { onOwnerMessagesChanged } from '@/lib/owner-messages-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'

const NONE: readonly OwnerMessage[] = []

let messages: readonly OwnerMessage[] = NONE
// Cleared here, not yet confirmed: a read that started earlier must not bring them back.
const clearing = new Set<string>()
let reading = false
// Set while nothing was ever read and the latest read failed: what waits is unknown.
let unread = true
let readFailed = false
let readAgain = false
let stopNotices: (() => void) | null = null
const listeners = new Set<() => void>()

function publish(next: readonly OwnerMessage[]): void {
  const open = next.filter((message) => !clearing.has(message.id))
  messages = open.length > 0 ? open : NONE
  for (const listener of listeners) {
    listener()
  }
}

async function read(): Promise<void> {
  if (reading) {
    readAgain = true
    return
  }
  reading = true
  do {
    readAgain = false
    try {
      const answer = await callRuntimeRpc<{ messages: OwnerMessage[] }>(
        ownBotHost().target,
        'ownerMessages.owner.list',
        undefined,
        { background: true }
      )
      // Something changed while this one was on its way; the next read has it.
      if (!readAgain) {
        unread = false
        readFailed = false
        publish(answer.messages)
      }
    } catch (error) {
      // The last list stays; the next notice, or opening Activity, reads again.
      console.warn('Failed to read agent messages:', error)
      if (unread) {
        readFailed = true
        publish(messages)
      }
    }
  } while (readAgain)
  reading = false
}

const readOnReturn = (): void => void read()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!stopNotices) {
    const stopEvents = onOwnerMessagesChanged(readOnReturn, ownBotHost().hostId)
    // A notice sent while this window reloaded or was offline is not sent again.
    window.addEventListener('focus', readOnReturn)
    window.addEventListener('online', readOnReturn)
    stopNotices = () => {
      stopEvents()
      window.removeEventListener('focus', readOnReturn)
      window.removeEventListener('online', readOnReturn)
    }
  }
  void read()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopNotices?.()
      stopNotices = null
    }
  }
}

export function useOwnerMessages(): readonly OwnerMessage[] {
  return useSyncExternalStore(subscribe, () => messages)
}

/** True while no read has answered and the latest one failed. */
export function useOwnerMessagesReadFailed(): boolean {
  return useSyncExternalStore(subscribe, () => readFailed)
}

export const retryOwnerMessages = (): void => void read()

/** Hides them at once; a refused clear brings its message back. */
export function clearOwnerMessages(ids: readonly string[]): void {
  const before = messages
  ids.forEach((id) => clearing.add(id))
  publish(before)
  for (const id of ids) {
    void callRuntimeRpc(ownBotHost().target, 'ownerMessages.owner.clear', { id }).then(
      () => settleClear(id),
      (error: unknown) => {
        console.warn('Failed to clear an agent message:', error)
        settleClear(
          id,
          before.find((message) => message.id === id)
        )
      }
    )
  }
}

function settleClear(id: string, refused?: OwnerMessage): void {
  clearing.delete(id)
  if (refused && !messages.some((message) => message.id === id)) {
    publish([...messages, refused].toSorted((a, b) => a.createdAt - b.createdAt))
  }
  void read()
}
