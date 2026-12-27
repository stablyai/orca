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
        publish(answer.messages)
      }
    } catch (error) {
      // The last list stays; the next notice, or opening Activity, reads again.
      console.warn('Failed to read agent messages:', error)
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

/** Hides them at once; a refused clear brings its message back. */
export function clearOwnerMessages(ids: readonly string[]): void {
  const before = messages
  ids.forEach((id) => clearing.add(id))
  publish(before)
  for (const id of ids) {
    // A question names the wording the owner saw, so a newer one is not set aside unread.
    const revision = before.find((message) => message.id === id)?.revision
    void callRuntimeRpc(ownBotHost().target, 'ownerMessages.owner.clear', { id, revision }).then(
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

/** Sends the owner's answer to the wording they read. Taken, the question leaves the list; refused, it
 *  stays, and a reworded one is read again. */
export async function answerOwnerQuestion(question: OwnerMessage, text: string): Promise<void> {
  try {
    await callRuntimeRpc(ownBotHost().target, 'ownerMessages.owner.answer', {
      id: question.id,
      revision: question.revision,
      text
    })
  } catch (error) {
    void read()
    throw error
  }
  clearing.add(question.id)
  publish(messages)
  settleClear(question.id)
}
