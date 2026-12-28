import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import type {
  RemovedStatusSession,
  StructuredAgentSessionStatusSubscriber
} from './structured-agent-session-status-feed-deps'
import {
  StructuredAgentSessionClosedChats,
  type StructuredClosedChatStore
} from './structured-agent-session-closed-chats'

/** How many removed sessions a new reader is told of; older ones stay only on readers offline since. */
const RECENTLY_REMOVED_STATUS_MAX = 256

export class StructuredAgentSessionStatusSubscriptions {
  private readonly subscribers = new Map<string, StructuredAgentSessionStatusSubscriber>()
  // Snapshots merge into what a reader kept, so one offline at a removal learns of it on its return.
  // In memory only: a reader offline across a host restart keeps the stale row until it reloads.
  private readonly recentlyRemoved = new Map<string, RemovedStatusSession>()

  private readonly closedChats: StructuredAgentSessionClosedChats

  constructor(closedChatStore: () => StructuredClosedChatStore | undefined) {
    this.closedChats = new StructuredAgentSessionClosedChats(
      closedChatStore,
      (event) => this.broadcast(event),
      () => this.subscribers.size > 0
    )
  }

  /** Registers a reader and sends it its snapshot: `sessions` and the closed chats. */
  join(
    subscriber: StructuredAgentSessionStatusSubscriber,
    sessions: AgentSessionStatusSummary[]
  ): () => void {
    const closedChats = this.closedChats.read()
    this.subscribers.set(subscriber.id, subscriber)
    // Before its snapshot, which restores any session listed again.
    this.emitRemoved(subscriber, [...this.recentlyRemoved.values()])
    this.emit(subscriber, {
      type: 'snapshot',
      sessions,
      ...(closedChats.length > 0 ? { closedChats } : {})
    })
    return () => this.unsubscribe(subscriber.id)
  }

  remove(sessions: readonly RemovedStatusSession[]): void {
    for (const session of sessions) {
      this.recentlyRemoved.set(session.sessionId, session)
    }
    for (const sessionId of this.recentlyRemoved.keys()) {
      if (this.recentlyRemoved.size <= RECENTLY_REMOVED_STATUS_MAX) {
        break
      }
      this.recentlyRemoved.delete(sessionId)
    }
    // Map iteration permits failed subscribers to remove themselves.
    for (const subscriber of this.subscribers.values()) {
      this.emitRemoved(subscriber, sessions)
    }
  }

  private emitRemoved(
    subscriber: StructuredAgentSessionStatusSubscriber,
    sessions: readonly RemovedStatusSession[]
  ): void {
    const sessionIds = sessions.flatMap(({ sessionId, agent }) =>
      subscriber.readsAgent?.(agent) === false ? [] : [sessionId]
    )
    if (sessionIds.length > 0) {
      this.emit(subscriber, { type: 'removed', sessionIds })
    }
  }

  unsubscribe(id: string): void {
    const subscriber = this.subscribers.get(id)
    if (subscriber) {
      this.subscribers.delete(id)
      this.closedChats.release()
      try {
        subscriber.emit({ type: 'end' })
      } catch {}
    }
  }

  broadcast = (event: AgentSessionStatusEvent): void => {
    if (event.type === 'status') {
      // A published status supersedes any prior removal tombstone for the same session.
      this.recentlyRemoved.delete(event.session.sessionId)
    }
    // Map iteration permits failed subscribers to remove themselves.
    for (const subscriber of this.subscribers.values()) {
      this.emit(subscriber, event)
    }
  }

  emit(subscriber: StructuredAgentSessionStatusSubscriber, event: AgentSessionStatusEvent): void {
    try {
      subscriber.emit(event)
    } catch {
      this.subscribers.delete(subscriber.id)
      this.closedChats.release()
    }
  }
}
