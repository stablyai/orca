import type { AgentSessionStatusEvent } from '../../../../shared/agent-session/agent-session-wire'
import type {
  RemovedStatusSession,
  StructuredAgentSessionNamedChats,
  StructuredAgentSessionStatusSubscriber
} from './structured-agent-session-status-feed-deps'

/** How many removed sessions a new reader is told of; older ones stay only on readers offline since. */
const RECENTLY_REMOVED_STATUS_MAX = 256

export class StructuredAgentSessionStatusSubscriptions {
  private readonly subscribers = new Map<string, StructuredAgentSessionStatusSubscriber>()
  // Snapshots merge into what a reader kept, so one offline at a removal learns of it on its return.
  // In memory only: a reader offline across a host restart keeps the stale row until it reloads.
  private readonly recentlyRemoved = new Map<string, RemovedStatusSession>()

  add(subscriber: StructuredAgentSessionStatusSubscriber): () => void {
    this.subscribers.set(subscriber.id, subscriber)
    // Before its snapshot, which restores any session listed again.
    this.emitRemoved(subscriber, [...this.recentlyRemoved.values()])
    return () => this.unsubscribe(subscriber.id)
  }

  placeReaders = (agent?: string): StructuredAgentSessionStatusSubscriber[] =>
    [...this.subscribers.values()].filter(
      (reader) => reader.readsPlaces && (!agent || reader.readsAgent?.(agent) !== false)
    )

  has(subscriber: StructuredAgentSessionStatusSubscriber): boolean {
    return this.subscribers.get(subscriber.id) === subscriber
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
      try {
        subscriber.emit({ type: 'end' })
      } catch {}
    }
  }

  broadcast = (event: AgentSessionStatusEvent, naming?: StructuredAgentSessionNamedChats): void => {
    if (event.type === 'status') {
      // A published status supersedes any prior removal tombstone for the same session.
      this.recentlyRemoved.delete(event.session.sessionId)
    }
    // Map iteration permits failed subscribers to remove themselves.
    for (const subscriber of this.subscribers.values()) {
      this.emit(subscriber, event, naming)
    }
  }

  emit(
    subscriber: StructuredAgentSessionStatusSubscriber,
    event: AgentSessionStatusEvent,
    naming?: StructuredAgentSessionNamedChats
  ): void {
    try {
      subscriber.emit(event, naming)
    } catch {
      this.subscribers.delete(subscriber.id)
    }
  }
}
