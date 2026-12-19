// Keyed subscriber registry for the turn-completion feed: session-scoped listeners never hear unrelated chats.

import type { ChatStateReader } from './chat-turn-running'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type {
  AgentSessionAttentionEdge,
  StructuredAttentionState
} from '../../../../shared/agent-session/view/agent-session-attention'
import {
  hearsTurnCompletionEdge,
  type TurnCompletionAudience
} from './structured-agent-session-turn-completion-audience'

export type StructuredAgentSessionTurnCompletionSubscriber = {
  id: string
  /** When set, only this session's completions, prompts and callbacks reach this subscriber. */
  sessionId?: string
  emit: (event: AgentSessionTurnCompletionEvent) => void
  /** Older clients misread prompt arms, so delivery requires opt-in. */
  includePrompts?: boolean
  userNotifications?: boolean
  /** Only a reported, coordinator-actionable approval can defer a person's alert. */
  routeWorkerPrompt?: (
    event: Extract<AgentSessionAttentionEdge, { type: 'prompt' }>
  ) => void | Promise<boolean>
  /** Also hears an end live work holds, when it ends, and not again when it is announced. */
  includeHeld?: boolean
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
  private readonly delayed = new Map<string, (state?: StructuredAttentionState) => void>()

  cancelDelayed(sessionId: string): void {
    this.delayed.get(sessionId)?.()
  }

  clearDelayed(): void {
    for (const cancel of this.delayed.values()) {
      cancel()
    }
  }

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

  hasObserved(): boolean {
    return this.observed.size > 0
  }

  notifyObserved(sessionId: string, running: boolean, awaitingPerson = false): void {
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

  publishState(
    scope: StructuredAttentionState['scope'],
    sessionId: string,
    pendingPromptIds: readonly string[],
    cursor: NonNullable<StructuredAttentionState['journalCursor']>
  ): void {
    const state = { scope, sessionId, pendingPromptIds, journalCursor: { ...cursor } }
    this.delayed.get(state.sessionId)?.(state)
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
    this.cancelDelayed(sessionId)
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
    singlePrompt = false
  ): void {
    const recording = audience === 'held-aware'
    const sessionId =
      event.type === 'completion' ? event.completion.sessionId : event.prompt.sessionId
    const alerts: StructuredAgentSessionTurnCompletionSubscriber[] = []
    let routed: Promise<boolean> | void = undefined
    const deliver = (subscriber: StructuredAgentSessionTurnCompletionSubscriber): void => {
      if (
        !hearsTurnCompletionEdge(subscriber, audience) ||
        (!recording && heard?.has(subscriber.id))
      ) {
        return
      }
      try {
        if (event.type === 'prompt' && singlePrompt && !event.prompt.asksOnlyQuestions) {
          if (subscriber.routeWorkerPrompt) {
            routed = subscriber.routeWorkerPrompt(event)
            return
          }
          if (subscriber.userNotifications) {
            alerts.push(subscriber)
            return
          }
        }
        subscriber.emit(event)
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
    if (alerts.length) {
      this.notifyAfterRouting(sessionId, alerts, event, routed)
    }
  }

  private notifyAfterRouting(
    sessionId: string,
    alerts: StructuredAgentSessionTurnCompletionSubscriber[],
    event: AgentSessionAttentionEdge,
    routed: Promise<boolean> | void
  ): void {
    const notify = (): void => {
      for (const subscriber of alerts) {
        const current =
          subscriber.sessionId === undefined ? this.hostWide : this.bySession.get(sessionId)
        if (current?.get(subscriber.id) !== subscriber) {
          continue
        }
        try {
          subscriber.emit(event)
        } catch {
          this.remove(subscriber.id)
        }
      }
    }
    if (!routed) {
      notify()
      return
    }
    this.delayed.get(sessionId)?.()
    const cancel = (state?: StructuredAttentionState): void => {
      if (
        state &&
        event.type === 'prompt' &&
        state.journalCursor?.epoch === event.prompt.journalCursor?.epoch &&
        state.pendingPromptIds.includes(event.prompt.promptId)
      ) {
        return
      }
      clearTimeout(timer)
      this.delayed.delete(sessionId)
    }
    const flush = (): void => {
      if (this.delayed.get(sessionId) !== cancel) {
        return
      }
      cancel()
      notify()
    }
    // Don't let a slow journal read hold an ordinary alert or a stalled coordinator hide an approval.
    let timer = setTimeout(flush, 1000)
    timer.unref?.()
    this.delayed.set(sessionId, cancel)
    void routed.then((delegated) => {
      if (this.delayed.get(sessionId) !== cancel) {
        return
      }
      if (!delegated) {
        flush()
        return
      }
      clearTimeout(timer)
      timer = setTimeout(flush, 60_000)
      timer.unref?.()
    }, flush)
  }
}
