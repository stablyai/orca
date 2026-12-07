// Derive attention edges on the host so background chats work without a renderer reader.
// Completion and prompt events are live-only; late subscribers receive no replay.

import { chatTurnRunning } from './chat-turn-running'
import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentSessionAttentionEdge } from '../../../../shared/agent-session/view/agent-session-attention'
import type { StructuredAgentSessionLatestRequest } from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { TurnCompletionAudience } from './structured-agent-session-turn-completion-audience'
import { TurnCompletionSubscriberRegistry } from './structured-agent-session-turn-completion-subscribers'
import { structuredAgentSessionTurnHold } from './structured-agent-session-turn-hold'
import {
  onlyQuestions,
  PromptHoldGate,
  type SessionPromptHolds
} from './structured-agent-session-prompt-hold'
import type {
  StructuredAgentSessionStatusState,
  StructuredAgentSessionJournalProjection
} from './structured-agent-session-status-journal-projection'
import {
  pausedRefusal,
  sameMark,
  settledMark,
  type CompletionFeedCursor,
  type CompletionFeedSession,
  type RequestMark,
  type StructuredAgentSessionTurnCompletionFeedDeps,
  type StructuredAgentSessionTurnCompletionSubscriber
} from './structured-agent-session-turn-completion-feed-contract'

/** Missing baseline makes first observation silent; settled/prompts track already-accounted edges. */
type SessionBaseline = CompletionFeedCursor & {
  settled: RequestMark | null
  // The end running workers hold, and the subscribers already told it.
  held: (RequestMark & { heard: Set<string> }) | null
  // The end a send not yet run held back (owesWork): told before that send's paused refusal.
  deferred: AgentSessionTurnCompletion | null
  prompts: ReadonlySet<string>
  asksOnlyQuestions: boolean
  latestState: StructuredAgentSessionStatusState
  promptHolds: SessionPromptHolds
}

export class StructuredAgentSessionTurnCompletionFeed {
  private readonly subscribers = new TurnCompletionSubscriberRegistry()
  private readonly baselines = new Map<string, SessionBaseline>()
  private readonly promptHoldGate = new PromptHoldGate()

  constructor(private readonly deps: StructuredAgentSessionTurnCompletionFeedDeps) {}

  subscribe(subscriber: StructuredAgentSessionTurnCompletionSubscriber): () => void {
    this.subscribers.add(subscriber)
    subscriber.readsState?.(async (id) =>
      this.deps.sessions.has(id) ? this.deps.readStatusState(id) : null
    )
    return () => this.unsubscribe(subscriber.id)
  }

  unsubscribe(id: string): void {
    const subscriber = this.subscribers.remove(id)
    if (!subscriber) {
      return
    }
    try {
      subscriber.emit({ type: 'end' })
    } catch {
      // The transport is already gone; teardown must remain idempotent.
    }
  }

  /** A closed session: its reattachment baselines silently instead of announcing old work. */
  forget(sessionId: string): void {
    this.promptHoldGate.delete(this.baselines.get(sessionId)?.promptHolds)
    this.baselines.delete(sessionId)
    this.subscribers.notifyClosed(sessionId)
  }

  /** Cancel pending prompt holds and block new ones once shutdown begins. */
  stopPromptHolds = (): void => this.promptHoldGate.stop()

  /** Cancel pending prompt hold timers and drop baselines on host teardown. */
  clear(): void {
    this.promptHoldGate.stop()
    this.baselines.clear()
  }

  /** When prompt and clean completion coincide, keep prompt identity; send completion only to legacy clients.
   * Failures reach everyone; first/historical observations and repeated identities stay silent. */
  async observe(
    sessionId: string,
    journal?: AgentSessionJournal,
    options?: { historical?: boolean }
  ): Promise<void> {
    const session = this.deps.sessions.get(sessionId)
    const state = session ? await this.deps.readStatusState(sessionId, journal) : null
    if (!session || !state) {
      return
    }
    const cursor = (journal ?? session.journal).cursor()
    this.observeState(sessionId, session, cursor, state, options)
  }

  /** SQL status and completion share the validated observer answer, without a second read. */
  observeProjection(
    sessionId: string,
    projection: Pick<StructuredAgentSessionJournalProjection, 'epoch' | 'sequence' | 'state'>,
    options?: { historical?: boolean }
  ): void {
    const session = this.deps.sessions.get(sessionId)
    if (session) {
      const { epoch, sequence } = projection
      this.observeState(sessionId, session, { epoch, sequence }, projection.state, options)
    }
  }

  private observeState(
    sessionId: string,
    session: CompletionFeedSession,
    cursor: CompletionFeedCursor,
    state: StructuredAgentSessionStatusState,
    options?: { historical?: boolean }
  ): void {
    if (this.subscribers.hasObserved()) {
      this.subscribers.notifyObserved(sessionId, chatTurnRunning(state))
    }
    const request = state.latestRequest
    const prompts = new Set(state.pendingPromptIds)
    const asksOnlyQuestions = state.summary.attentionAsksOnlyQuestions === true
    const baseline = this.baselines.get(sessionId)
    if (!baseline || options?.historical || [...baseline.prompts].some((id) => !prompts.has(id))) {
      this.publishState(session, sessionId, state.pendingPromptIds)
    }
    if (!baseline || options?.historical) {
      this.promptHoldGate.delete(baseline?.promptHolds)
      const next: SessionBaseline = {
        ...cursor,
        settled: settledMark(request),
        held: null,
        deferred: null,
        prompts,
        asksOnlyQuestions,
        latestState: state,
        promptHolds: this.promptHoldGate.create({
          isCurrent: () => this.baselines.get(sessionId) === next,
          readSettled: () => next.settled,
          readPrompts: () => next.prompts,
          readAsksOnlyQuestions: () => next.asksOnlyQuestions,
          readLatestState: () => next.latestState,
          readTurnHold: (latest) =>
            latest.latestRequest
              ? structuredAgentSessionTurnHold(
                  latest,
                  latest.latestRequest,
                  () => this.deps.readChildWork(sessionId),
                  () => this.deps.readAsyncQuestionsSkippedThrough?.(sessionId)
                )
              : null,
          broadcastPromptAware: (event, heard) => this.broadcast(event, 'prompt-aware', heard)
        })
      }
      this.baselines.set(sessionId, next)
      return
    }
    if (baseline.epoch !== cursor.epoch || cursor.sequence < baseline.sequence) {
      // Rewind/import changes identity without a provider edge; silently replace the baseline.
      baseline.promptHolds.clear()
      baseline.epoch = cursor.epoch
      baseline.sequence = cursor.sequence
      baseline.settled = settledMark(request)
      baseline.held = null
      baseline.deferred = null
      baseline.prompts = prompts
      baseline.asksOnlyQuestions = asksOnlyQuestions
      baseline.latestState = state
      return
    }
    baseline.sequence = cursor.sequence
    const raised = state.pendingPromptIds.filter((id) => !baseline.prompts.has(id))
    baseline.prompts = prompts
    baseline.asksOnlyQuestions = asksOnlyQuestions
    baseline.latestState = state
    const settled = this.settledCompletion(sessionId, session, state, baseline)
    if (settled) {
      const { completion, held, heard, before, beforeHeard } = settled
      if (before) {
        before.journalCursor = cursor
        this.broadcast({ type: 'completion', completion: before }, 'all', beforeHeard)
      }
      completion.journalCursor = cursor
      const restatesPrompt = completion.awaitingUser === true && completion.outcome === 'success'
      const audience = held ? 'held-aware' : restatesPrompt ? 'legacy' : 'all'
      // A held end goes only to those who hear held ends, and not to them again once announced.
      this.broadcast({ type: 'completion', completion }, audience, held ?? heard)
      if (!held && !restatesPrompt) {
        baseline.promptHolds.clearOwed()
        baseline.promptHolds.prune(prompts)
        return
      }
    }
    baseline.promptHolds.observe({
      sessionId,
      scope: session.params.location,
      cursor,
      raisedAt: this.deps.now(),
      pendingPromptIds: state.pendingPromptIds,
      raised,
      prompts,
      ...(settled && !settled.held && baseline.settled
        ? { owed: { ...settled, mark: baseline.settled } }
        : {})
    })
  }

  private publishState(
    session: CompletionFeedSession,
    sessionId: string,
    pendingPromptIds: readonly string[]
  ): void {
    this.subscribers.notifyState({ scope: session.params.location, sessionId, pendingPromptIds })
  }

  private settledCompletion(
    sessionId: string,
    session: CompletionFeedSession,
    state: StructuredAgentSessionStatusState,
    baseline: SessionBaseline
  ): {
    completion: AgentSessionTurnCompletion
    held?: Set<string>
    heard?: Set<string>
    before?: AgentSessionTurnCompletion
    beforeHeard?: Set<string>
  } | null {
    const request = state.latestRequest
    if (request?.turnState === 'running') {
      // Clear on running so each running-to-settled transition can fire, even for a reused ID.
      baseline.settled = null
      baseline.held = null
      baseline.deferred = null
      baseline.promptHolds.clearOwed()
      return null
    }
    const hold = (settled: StructuredAgentSessionLatestRequest) =>
      structuredAgentSessionTurnHold(
        state,
        settled,
        () => this.deps.readChildWork(sessionId),
        () => this.deps.readAsyncQuestionsSkippedThrough?.(sessionId)
      )
    if (state.owesWork) {
      // Kept: if the pause refuses the send that holds it back, that send never ran, so this end
      // is still news (the paused send's own completion names only the send).
      if (
        request?.outcome &&
        !pausedRefusal(request, state) &&
        !sameMark(baseline.settled, request) &&
        !hold(request)
      ) {
        baseline.deferred = this.completionOf(
          sessionId,
          session,
          state,
          request.id,
          request.outcome
        )
      }
      baseline.promptHolds.clearOwed()
      return null
    }
    if (
      !request ||
      (baseline.settled?.kind === request.kind && baseline.settled.id === request.id)
    ) {
      return null
    }
    // Live work defers this end. One running workers hold is news now to those who hear held ends:
    // its words are sent with it. A continuing goal's is not, as its later turns finish the answer.
    const held = hold(request)
    if (held) {
      if (held === 'goal' || sameMark(baseline.held, request)) {
        return null
      }
      baseline.held = { kind: request.kind, id: request.id, heard: new Set() }
      return {
        completion: this.completionOf(sessionId, session, state, request.id, 'success'),
        held: baseline.held.heard
      }
    }
    baseline.settled = settledMark(request)
    const before = pausedRefusal(request, state) ? baseline.deferred : null
    // Those who heard it held while its workers ran don't hear it again.
    const beforeHeard = before?.turnId === baseline.held?.id ? baseline.held?.heard : undefined
    baseline.deferred = null
    // No outcome means unknown; inferring success would alert on failures.
    if (!request.outcome) {
      return null
    }
    return {
      completion: this.completionOf(sessionId, session, state, request.id, request.outcome),
      ...(before ? { before: { ...before, beforePausedSend: request.id }, beforeHeard } : {}),
      ...(baseline.held && sameMark(baseline.held, request) ? { heard: baseline.held.heard } : {})
    }
  }

  private completionOf(
    sessionId: string,
    session: CompletionFeedSession,
    state: StructuredAgentSessionStatusState,
    turnId: string,
    outcome: AgentSessionTurnCompletion['outcome']
  ): AgentSessionTurnCompletion {
    return {
      scope: session.params.location,
      sessionId,
      turnId,
      outcome,
      completedAt: this.deps.now(),
      // Include attention here: remote clients receive status and completion streams unordered.
      ...(state.summary.status === 'attention'
        ? {
            awaitingUser: true as const,
            ...onlyQuestions(state.summary.attentionAsksOnlyQuestions)
          }
        : {}),
      ...(state.turnFailure ? { failure: state.turnFailure } : {}),
      ...(state.quiet ? { quiet: true as const } : {})
    }
  }

  /** `heard`: for a held end, records who hears it; for any other, those who already did. */
  private broadcast(
    event: AgentSessionAttentionEdge,
    audience: TurnCompletionAudience,
    heard?: Set<string>
  ): void {
    this.subscribers.broadcast(event, audience, heard)
  }
}
