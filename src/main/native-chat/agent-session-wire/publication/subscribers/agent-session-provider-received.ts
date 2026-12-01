import type { AgentSessionSubscribeEvent } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionProviderReceived } from '../../../../../shared/agent-session/view/live-read/agent-session-provider-received'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalWriterPublication } from '../../../agent-session-journal/journal-writer-changes'
import type { Subscriber } from './agent-session-subscribe-input'

type Attempt = {
  cursor: AgentJournalCursor
  fence: number
  current: () => boolean
  received?: true
}
type Reader = { adds: Set<Attempt>; removes: Set<number> }
type Chat = { cap: number; readers: Map<Subscriber, Reader>; attempts: Map<string, Attempt> }

export function decorateProviderReceived(
  event: AgentSessionSubscribeEvent,
  read: () => AgentSessionProviderReceived | undefined
): AgentSessionSubscribeEvent {
  try {
    const providerReceived = read()
    if (providerReceived && (event.type === 'batch' || event.type === 'snapshot')) {
      return { ...event, providerReceived }
    }
  } catch {
    // Decoration failure happens before the encoded ordinary frame is handed off.
  }
  return event
}

export class AgentSessionProviderReceipts {
  private readonly chats = new Map<string, Chat>()

  constructor(private readonly changed: (subscriber: Subscriber) => void) {}

  hasReaders = (id: string): boolean => this.chats.has(id)

  join(subscriber: Subscriber): void {
    const { providerReceivedCap: cap, sessionId } = subscriber
    if (!cap) {
      return
    }
    const chat = this.chats.get(sessionId) ?? { cap, readers: new Map(), attempts: new Map() }
    const removes = (subscriber.providerReceivedRemovals = new Set())
    chat.readers.set(subscriber, { adds: new Set(), removes })
    this.chats.set(sessionId, chat)
  }

  leave(subscriber: Subscriber): void {
    const chat = this.chats.get(subscriber.sessionId)
    if (chat?.readers.delete(subscriber) && chat.readers.size === 0) {
      this.chats.delete(subscriber.sessionId)
    }
  }

  arm(id: string, key: string, attempt: Attempt): (() => void) | undefined {
    const chat = this.chats.get(id)
    if (!chat || (!chat.attempts.has(key) && chat.attempts.size >= chat.cap)) {
      return
    }
    chat.attempts.set(key, attempt)
    return () => {
      const owner = this.chats.get(id)
      if (attempt.received || owner?.attempts.get(key) !== attempt || !attempt.current()) {
        return
      }
      attempt.received = true
      for (const [subscriber, reader] of owner.readers) {
        reader.adds.add(attempt)
        this.changed(subscriber)
      }
    }
  }

  committed(id: string, change: JournalWriterPublication): void {
    const chat = this.chats.get(id)
    if (!chat) {
      return
    }
    const remove = (key: string): void => {
      const attempt = chat.attempts.get(key)
      chat.attempts.delete(key)
      if (!attempt?.received) {
        return
      }
      const sequence = attempt.cursor.sequence
      for (const reader of chat.readers.values()) {
        if (!reader.adds.delete(attempt) && reader.removes.size < chat.cap) {
          reader.removes.add(sequence)
        }
      }
    }
    if (change.resetPrompts) {
      chat.attempts.clear()
      for (const reader of chat.readers.values()) {
        reader.adds.clear()
        reader.removes.clear()
      }
    }
    change.promptDispatches?.forEach((row) => remove(row.clientMessageId))
    change.receipts.forEach((receipt) => remove(receipt.clientMessageId))
  }

  read(subscriber: Subscriber, epoch: string, fence: number, full = false) {
    const chat = this.chats.get(subscriber.sessionId)
    const reader = chat?.readers.get(subscriber)
    if (!reader || !chat) {
      return
    }
    const received: number[] = []
    for (const attempt of full ? chat.attempts.values() : reader.adds) {
      const { cursor, fence: ownerFence } = attempt
      if (attempt.received && cursor.epoch === epoch && ownerFence === fence && attempt.current()) {
        received.push(cursor.sequence)
      }
    }
    reader.adds.clear()
    if (full) {
      reader.removes.clear()
    }
    return full ? { full: received } : received.length ? { add: received } : undefined
  }

  decorate(subscriber: Subscriber, event: AgentSessionSubscribeEvent) {
    if (event.type === 'snapshot') {
      return this.read(subscriber, event.page.epoch, event.fence, true)
    }
    const pending = subscriber.providerReceivedRemovals
    if (event.type === 'batch' && event.hostNow !== undefined && pending?.size) {
      const remove = [...pending]
      pending.clear()
      return { remove }
    }
    return undefined
  }
}
