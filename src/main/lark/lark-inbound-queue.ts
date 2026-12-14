import { larkConversationExternalId } from './lark-message-text'
import type { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

type InboundWork = (signal: AbortSignal) => Promise<void>
type QueuedMessage = {
  event: LarkInboundMessageEvent
  canOpenThread: boolean
  work: InboundWork
  resolve: (result?: Promise<void>) => void
}
type Conversation = {
  controller: AbortController
  tail: Promise<void>
  keys: Set<string>
  opening?: { event: LarkInboundMessageEvent; waiting: QueuedMessage[] }
}

export class LarkInboundQueue {
  private readonly conversations = new Map<string, Conversation>()

  constructor(private readonly store: LarkStateStore) {}

  findThread(event: LarkInboundMessageEvent) {
    return event.chatType === 'group'
      ? this.store.findThread(event.appId, {
          threadId: event.threadId,
          rootMessageId: event.rootId
        })
      : null
  }

  enqueue(
    event: LarkInboundMessageEvent,
    canOpenThread: boolean,
    work: InboundWork
  ): Promise<void> {
    return new Promise((resolve) => this.schedule({ event, canOpenThread, work, resolve }))
  }

  private schedule(item: QueuedMessage): void {
    const { event, canOpenThread, work } = item
    const thread = this.findThread(event)
    // Only a potential opening mention can be a pending root for replies in the same batch.
    const ids = thread
      ? [thread.rootMessageId, thread.threadId]
      : event.chatType === 'group'
        ? [event.threadId, canOpenThread ? event.messageId : undefined]
        : [event.chatId]
    const keys = ids.flatMap((id) => (id ? [larkConversationExternalId(event.appId, id)] : []))
    const root =
      !thread && event.chatType === 'group' && event.rootId
        ? this.conversations.get(larkConversationExternalId(event.appId, event.rootId))
        : undefined
    const existing = keys.map((key) => this.conversations.get(key)).find(Boolean) ?? root
    const entry: Conversation = existing ?? {
      controller: new AbortController(),
      tail: Promise.resolve(),
      keys: new Set<string>(),
      opening: !thread && canOpenThread ? { event, waiting: [] } : undefined
    }
    if (thread || entry.opening || event.chatType === 'p2p') {
      for (const key of keys) {
        entry.keys.add(key)
        this.conversations.set(key, entry)
      }
    }
    // Wait for registration before sharing a cancellation signal with a possible root.
    if (existing?.opening) {
      existing.opening.waiting.push(item)
      return
    }
    const { signal } = entry.controller
    const next = entry.tail
      .catch(() => undefined)
      .then(async () => {
        if (!signal.aborted) {
          await work(signal)
        }
      })
    entry.tail = next
    item.resolve(
      next.finally(() => {
        if (!signal.aborted && entry.tail === next) {
          this.release(entry, () => false)
        }
      })
    )
  }

  cancel(appId: string, containerId: string): boolean {
    const thread = this.store.findThread(appId, {
      threadId: containerId,
      rootMessageId: containerId
    })
    const rootId = thread?.rootMessageId ?? containerId
    const entry = this.conversations.get(larkConversationExternalId(appId, rootId))
    if (!entry) {
      return false
    }
    const opener = entry.opening?.event
    if (opener && rootId !== opener.messageId && rootId !== opener.threadId) {
      return false
    }
    this.release(entry, (event) =>
      thread
        ? this.findThread(event)?.threadId === thread.threadId
        : event.rootId === opener?.messageId ||
          (!!opener?.threadId && event.threadId === opener.threadId)
    )
    entry.controller.abort()
    return true
  }

  clear(appId: string): void {
    for (const [key, entry] of this.conversations) {
      if (key.startsWith(`${appId}:`)) {
        this.release(entry, () => true)
        entry.controller.abort()
      }
    }
  }

  private release(
    entry: Conversation,
    cancelled: (event: LarkInboundMessageEvent) => boolean
  ): void {
    for (const key of entry.keys) {
      if (this.conversations.get(key) === entry) {
        this.conversations.delete(key)
      }
    }
    // Drop all provisional aliases first, then resolve waiting messages in arrival order.
    const waiting = entry.opening?.waiting
    entry.opening = undefined
    for (const item of waiting ?? []) {
      if (cancelled(item.event)) {
        item.resolve()
      } else {
        this.schedule(item)
      }
    }
  }
}
