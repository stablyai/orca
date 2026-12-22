// Keyed subscriber registry for the turn-completion feed: session-scoped listeners never hear unrelated chats.

import { chatAwaitsPerson, chatTurnRunning, type ChatStateReader } from './chat-turn-running'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type {
  AgentSessionAttentionEdge,
  StructuredAttentionState
} from '../../../../shared/agent-session/view/agent-session-attention'
import {
  hearsTurnCompletionEdge,
  type TurnCompletionAudience
} from './structured-agent-session-turn-completion-audience'

/** A missed early read gets one chance at the original cursor when this queue moves. */
export function queuedTurnEnd(ids?: string[]) {
  if (!ids?.length) {
    return undefined
  }
  const { promise, resolve } = Promise.withResolvers<boolean>()
  return { owed: new Set(ids), promise, resolve }
}

export type StructuredAgentSessionTurnCompletionSubscriber = {
  id: string
  /** When set, only this session's completions, prompts and callbacks reach this subscriber. */
  sessionId?: string
  emit: (
    event: AgentSessionTurnCompletionEvent,
    owedMessageIds?: ReadonlySet<string>,
    queueAdvanced?: Promise<boolean>
  ) => void
  /** Older clients misread prompt arms, so delivery requires opt-in. */
  includePrompts?: boolean
  /** Also hears an end live work holds, when it ends, and not again when it is announced. */
  includeHeld?: boolean
  /** Accept a settled answer before a queued send starts, keeping that send for the next turn. */
  includeQueuedEnds?: boolean
  /** In-process reconciliation on restore and prompt removal. */
  onState?: (state: StructuredAttentionState) => void
  /** The session closed; a turn it was running ends with no completion. */
  onClosed?: (sessionId: string) => void
  /** Every status observation, before any filtering: whether its lead turn runs now. */
  onObserved?: (sessionId: string, running: boolean, awaitingPerson?: boolean) => void
  /** Given a reader of a chat's status as its journal stands now (null when not loaded here). */
  readsState?: (read: ChatStateReader) => void
}

export class TurnCompletionSubscriberRegistry {
  /** Host-wide subscribers (no `sessionId` filter). */
  private readonly hostWide = new Map<string, StructuredAgentSessionTurnCompletionSubscriber>()
  /** Session-scoped subscribers, keyed by `sessionId` so unrelated chats never visit them. */
  private readonly bySession = new Map<
    string,
    Map<string, StructuredAgentSessionTurnCompletionSubscriber>
  >()
  private readonly subscriberSession = new Map<string, string>()
  private readonly observed = new Set<StructuredAgentSessionTurnCompletionSubscriber>()
  private readonly state = new Set<StructuredAgentSessionTurnCompletionSubscriber>()
  private readonly closed = new Set<StructuredAgentSessionTurnCompletionSubscriber>()

  add(subscriber: StructuredAgentSessionTurnCompletionSubscriber): void {
    this.remove(subscriber.id)
    if (subscriber.sessionId !== undefined) {
      let bucket = this.bySession.get(subscriber.sessionId)
      if (!bucket) {
        bucket = new Map()
        this.bySession.set(subscriber.sessionId, bucket)
      }
      bucket.set(subscriber.id, subscriber)
      this.subscriberSession.set(subscriber.id, subscriber.sessionId)
    } else {
      this.hostWide.set(subscriber.id, subscriber)
    }
    if (subscriber.onObserved) {
      this.observed.add(subscriber)
    }
    if (subscriber.onState) {
      this.state.add(subscriber)
    }
    if (subscriber.onClosed) {
      this.closed.add(subscriber)
    }
  }

  unsubscribe(id: string): void {
    try {
      this.remove(id)?.emit({ type: 'end' })
    } catch {
      // The transport is already gone.
    }
  }

  remove(id: string): StructuredAgentSessionTurnCompletionSubscriber | undefined {
    const sessionId = this.subscriberSession.get(id)
    let subscriber: StructuredAgentSessionTurnCompletionSubscriber | undefined
    if (sessionId !== undefined) {
      this.subscriberSession.delete(id)
      const bucket = this.bySession.get(sessionId)
      subscriber = bucket?.get(id)
      bucket?.delete(id)
      if (bucket?.size === 0) {
        this.bySession.delete(sessionId)
      }
    } else {
      subscriber = this.hostWide.get(id)
      this.hostWide.delete(id)
    }
    if (subscriber) {
      this.observed.delete(subscriber)
      this.state.delete(subscriber)
      this.closed.delete(subscriber)
    }
    return subscriber
  }

  observe(sessionId: string, state: Parameters<typeof chatTurnRunning>[0]): void {
    if (!this.observed.size) {
      return
    }
    const running = chatTurnRunning(state)
    const awaitingPerson = chatAwaitsPerson(state)
    for (const subscriber of this.observed) {
      if (subscriber.sessionId !== undefined && subscriber.sessionId !== sessionId) {
        continue
      }
      try {
        subscriber.onObserved?.(sessionId, running, awaitingPerson)
      } catch {
        // One reader's failure never costs this commit its attention edge.
      }
    }
  }

  notifyState(state: StructuredAttentionState): void {
    for (const subscriber of this.state) {
      if (subscriber.sessionId !== undefined && subscriber.sessionId !== state.sessionId) {
        continue
      }
      try {
        subscriber.onState?.(state)
      } catch {
        // Delivery bookkeeping cannot cost this commit its attention edge.
      }
    }
  }

  notifyClosed(sessionId: string): void {
    for (const subscriber of this.closed) {
      if (subscriber.sessionId !== undefined && subscriber.sessionId !== sessionId) {
        continue
      }
      try {
        subscriber.onClosed?.(sessionId)
      } catch {
        // One subscriber's bookkeeping cannot cost another its close.
      }
    }
  }

  broadcast(
    event: AgentSessionAttentionEdge,
    audience: TurnCompletionAudience,
    heard?: Set<string>,
    queued?: ReturnType<typeof queuedTurnEnd>
  ): void {
    const recording = audience === 'held-aware'
    const owed = queued?.owed
    const sessionId =
      event.type === 'completion' ? event.completion.sessionId : event.prompt.sessionId
    const deliver = (subscriber: StructuredAgentSessionTurnCompletionSubscriber): void => {
      if (
        !hearsTurnCompletionEdge(subscriber, audience) ||
        (owed && !subscriber.includeQueuedEnds) ||
        heard?.has(subscriber.id)
      ) {
        return
      }
      try {
        subscriber.emit(event, owed, queued?.promise)
        if (recording) {
          heard?.add(subscriber.id)
        }
      } catch {
        this.remove(subscriber.id)
      }
    }
    for (const subscriber of this.hostWide.values()) {
      deliver(subscriber)
    }
    const scoped = this.bySession.get(sessionId)
    if (scoped) {
      for (const subscriber of scoped.values()) {
        deliver(subscriber)
      }
    }
  }
}
