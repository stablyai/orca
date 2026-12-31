// Keyed subscriber registry for the turn-completion feed: session-scoped listeners never hear unrelated chats.

import type { ObservedChatStateReader } from './chat-turn-running'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type {
  AgentSessionAttentionEdge,
  StructuredAttentionState
} from '../../../../shared/agent-session/view/agent-session-attention'
import {
  hearsTurnCompletionEdge,
  type TurnCompletionAudience
} from './structured-agent-session-turn-completion-audience'
import {
  CoordinatorApprovalHolds,
  type ApprovalCoordinator
} from './structured-agent-session-coordinator-approval-hold'

type PromptEdge = Extract<AgentSessionAttentionEdge, { type: 'prompt' }>

export type StructuredAgentSessionTurnCompletionSubscriber = {
  id: string
  /** When set, only this session's completions, prompts and callbacks reach this subscriber. */
  sessionId?: string
  emit: (event: AgentSessionTurnCompletionEvent) => void
  /** Older clients misread prompt arms, so delivery requires opt-in. */
  includePrompts?: boolean
  /** Its prompts alert a person, so one a coordinator may answer waits for that answer. */
  userNotifications?: boolean
  /** Takes a chat's sole approval in place of `emit`; names the live coordinator that may answer it. */
  routeWorkerPrompt?: (event: PromptEdge) => void | Promise<ApprovalCoordinator | null>
  /** Also hears an end live work holds, when it ends, and not again when it is announced. */
  includeHeld?: boolean
  /** Also hears a prompt left open before a restart, once its agent is back to take the answer. */
  includeReopened?: boolean
  /** Also hears each prompt raised together with an announced one; everyone else hears only that one. */
  includeRaisedTogether?: boolean
  /** Set to hear every successful end, also one a newer turn replaced before it was announced. Called
   *  first when a turn ends while a sent message waits: its end follows once that message can no
   *  longer join it, or the chat closes. */
  onReplyWaits?: (sessionId: string, turnId: string) => void
  /** In-process reconciliation on restore and prompt removal. */
  onState?: (state: StructuredAttentionState) => void
  /** The session closed; a turn it was running ends with no completion. */
  onClosed?: (sessionId: string) => void
  /** Every status observation, before any filtering: whether its lead turn runs now. */
  onObserved?: (sessionId: string, running: boolean, awaitingPerson?: boolean) => void
  /** Given a reader of a chat's status as its journal stands now (null when not loaded here). */
  readsState?: (read: ObservedChatStateReader) => void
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
  private readonly replyWaits = new Set<StructuredAgentSessionTurnCompletionSubscriber>()
  readonly approvalHolds = new CoordinatorApprovalHolds()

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
    if (subscriber.onReplyWaits) {
      this.replyWaits.add(subscriber)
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
      this.replyWaits.delete(subscriber)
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

  notifyState(state: StructuredAttentionState): void {
    this.approvalHolds.settle(state)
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
    this.approvalHolds.closed(sessionId)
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

  notifyReplyWaits(sessionId: string, turnId: string): void {
    for (const subscriber of this.replyWaits) {
      if (subscriber.sessionId !== undefined && subscriber.sessionId !== sessionId) {
        continue
      }
      try {
        subscriber.onReplyWaits?.(sessionId, turnId)
      } catch {
        // One subscriber's bookkeeping cannot cost another its reply.
      }
    }
  }

  broadcast(
    event: AgentSessionAttentionEdge,
    audience: TurnCompletionAudience,
    heard?: Set<string>,
    solePrompt = false
  ): void {
    const recording = audience === 'held-aware'
    const sessionId =
      event.type === 'completion' ? event.completion.sessionId : event.prompt.sessionId
    const approval =
      event.type === 'prompt' && solePrompt && !event.prompt.asksOnlyQuestions ? event : null
    let routed: Promise<ApprovalCoordinator | null> | void = undefined
    const deliver = (subscriber: StructuredAgentSessionTurnCompletionSubscriber): void => {
      if (
        !hearsTurnCompletionEdge(subscriber, audience) ||
        (!recording && heard?.has(subscriber.id))
      ) {
        return
      }
      if (approval && subscriber.userNotifications) {
        return
      }
      try {
        if (approval && subscriber.routeWorkerPrompt) {
          routed = subscriber.routeWorkerPrompt(approval)
          return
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
    if (approval && routed) {
      this.approvalHolds.start(approval.prompt, routed, () => this.alert(approval))
    } else if (approval) {
      this.alert(approval)
    }
  }

  /** Reads who listens now: a client may have reconnected during the hold. */
  private alert(event: PromptEdge): void {
    const scoped = this.bySession.get(event.prompt.sessionId)
    for (const subscriber of [...this.hostWide.values(), ...(scoped?.values() ?? [])]) {
      if (!subscriber.userNotifications || !hearsTurnCompletionEdge(subscriber, 'prompt-aware')) {
        continue
      }
      try {
        subscriber.emit(event)
      } catch {
        this.remove(subscriber.id)
      }
    }
  }
}
