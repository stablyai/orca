import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { LiveTextReaders } from '../../journal-ingress/structured-agent-session-event-sink'
import type { SubscriberLiveTextSource } from './agent-session-subscriber-live-text'

const LIVE_TEXT_OBSERVER_READERS: LiveTextReaders = { appends: true, shown: true }

export type LiveTextObserver = (items: readonly AgentJournalRenderItem[]) => void

/** Lightweight live-text watch for local connectors; does not bump viewer subscriberCount. */
export class AgentSessionLiveTextObservers {
  private readonly bySession = new Map<string, Set<LiveTextObserver>>()

  observe = (sessionId: string, observer: LiveTextObserver): (() => void) => {
    let observers = this.bySession.get(sessionId)
    if (!observers) {
      observers = new Set()
      this.bySession.set(sessionId, observers)
    }
    observers.add(observer)
    return () => {
      observers.delete(observer)
      if (observers.size === 0) {
        this.bySession.delete(sessionId)
      }
    }
  }

  publish(sessionId: string, read: SubscriberLiveTextSource): void {
    const observers = this.bySession.get(sessionId)
    if (!observers || observers.size === 0) {
      return
    }
    const items = typeof read === 'function' ? read(LIVE_TEXT_OBSERVER_READERS) : read
    if (items.length === 0) {
      return
    }
    for (const observer of Array.from(observers)) {
      try {
        observer(items)
      } catch (error) {
        console.warn('[agent-session] live text observer threw', error)
      }
    }
  }

  mergeReaders(sessionId: string, subReaders: LiveTextReaders | null): LiveTextReaders | null {
    if (!this.bySession.has(sessionId)) {
      return subReaders
    }
    if (!subReaders) {
      return LIVE_TEXT_OBSERVER_READERS
    }
    return {
      appends: true,
      shown: true,
      groups: [...(subReaders.groups ?? [subReaders]), LIVE_TEXT_OBSERVER_READERS]
    }
  }

  clear(): void {
    this.bySession.clear()
  }
}
