// The open messages agents on this computer wrote for their owner, one read shared by the inbox and its dot.
import { useSyncExternalStore } from 'react'
import { ownBotHost } from '@/lib/bot-hosts'
import { onOwnerMessagesChanged } from '@/lib/owner-messages-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { OwnerMessage } from '../../../../../shared/owner-messages/owner-message'

const NONE: readonly OwnerMessage[] = []

let messages: readonly OwnerMessage[] = NONE
let reading = false
let readAgain = false
let stopNotices: (() => void) | null = null
const listeners = new Set<() => void>()

function publish(next: readonly OwnerMessage[]): void {
  messages = next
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
  try {
    do {
      readAgain = false
      const answer = await callRuntimeRpc<{ messages: OwnerMessage[] }>(
        ownBotHost().target,
        'ownerMessages.owner.list',
        undefined,
        { background: true }
      )
      publish(answer.messages.length > 0 ? answer.messages : NONE)
    } while (readAgain)
  } catch (error) {
    // The last list stays; the next notice, or opening Activity, reads again.
    console.warn('Failed to read agent messages:', error)
  } finally {
    reading = false
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  stopNotices ??= onOwnerMessagesChanged(() => void read(), ownBotHost().hostId)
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

/** Hides them at once; a refused clear brings them back with the read that follows. */
export function clearOwnerMessages(ids: readonly string[]): void {
  const cleared = new Set(ids)
  publish(messages.filter((message) => !cleared.has(message.id)))
  void Promise.allSettled(
    ids.map((id) => callRuntimeRpc(ownBotHost().target, 'ownerMessages.owner.clear', { id }))
  ).then(() => read())
}
