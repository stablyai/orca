// Derive attention edges on the host so background chats work without a renderer reader.
// Completion and prompt events are live-only; late subscribers receive no replay.

import { chatTurnRunning, type ChatStateReader } from './chat-turn-running'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionTurnCompletion,
  AgentSessionTurnCompletionEvent
} from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type {
  AgentSessionAttentionEdge,
  StructuredAttentionState
} from '../../../../shared/agent-session/view/agent-session-attention'
import type { AgentChildWorkLivenessCandidate } from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredAgentSessionLatestRequest } from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { UsageLimitDeliveryHooks } from '../recovery/structured-agent-session-usage-limit-switch-hold'
import type { TurnCompletionAudience } from './structured-agent-session-turn-completion-audience'
import { TurnCompletionSubscriberRegistry } from './structured-agent-session-turn-completion-subscribers'
import {
  structuredAgentSessionTurnHold,
  turnCompletionOf
} from './structured-agent-session-turn-hold'
import { PromptHoldGate, type SessionPromptHolds } from './structured-agent-session-prompt-hold'
import type {
  StructuredAgentSessionStatusState,
  StructuredAgentSessionJournalProjection
} from './structured-agent-session-status-journal-projection'

export type StructuredAgentSessionTurnCompletionSubscriber = {
  id: string
  /** When set, only this session's completions, prompts and callbacks reach this subscriber. */
  sessionId?: string
  emit: (event: AgentSessionTurnCompletionEvent) => void
  /** Older clients misread prompt arms, so delivery requires opt-in. */
  includePrompts?: boolean
  /** Also hears an end live work holds, when it ends, and not again when it is announced. */
  includeHeld?: boolean
  /** In-process reconciliation on restore and prompt removal. */
  onState?: (state: StructuredAttentionState) => void
  /** The session closed; a turn it was running ends with no completion. */
  onClosed?: (sessionId: string) => void
  /** Every status observation, before any filtering: whether its lead turn runs now. */
  onObserved?: (sessionId: string, running: boolean) => void
  /** Given a reader of a chat's status as its journal stands now (null when not loaded here). */
  readsState?: (read: ChatStateReader) => void
}

type CompletionFeedCursor = { epoch: string; sequence: number }

type CompletionFeedSession = {
  journal: Pick<AgentSessionJournal, 'cursor'>
  params: { location: AgentSessionRecord['location'] }
}

export type StructuredAgentSessionTurnCompletionFeedDeps = {
  sessions: ReadonlyMap<string, CompletionFeedSession>
  now: () => number
  /** Reuse this commit’s status projection so events identify the request shown in the row. */
  readStatusState: (
    sessionId: string,
    journal?: AgentSessionJournal
  ) => Promise<StructuredAgentSessionStatusState | null>
  readChildWork: (sessionId: string) => readonly AgentChildWorkLivenessCandidate[] | undefined
  /** The person's Skip on the chat's async questions, saved on its record. */
  readAsyncQuestionsSkippedThrough?: (sessionId: string) => string | undefined
  /** Another saved account may take a failed turn over: its end waits, decided by its status
   *  publish, and its hold's release announces it (dropped when another account continues). */
  switchHolds?: Pick<UsageLimitDeliveryHooks, 'held' | 'parkEnd'>
}

type RequestMark = Pick<StructuredAgentSessionLatestRequest, 'kind' | 'id'>

/** Missing baseline makes first observation silent; settled/prompts track already-accounted edges. */
type SessionBaseline = CompletionFeedCursor & {
  settled: RequestMark | null
  // The end running workers hold, and the subscribers already told it.
  held: (RequestMark & { heard: Set<string> }) | null
  prompts: ReadonlySet<string>
  asksOnlyQuestions: boolean
  latestState: StructuredAgentSessionStatusState
  promptHolds: SessionPromptHolds
}

const sameMark = (a: RequestMark | null, b: RequestMark) => a?.kind === b.kind && a.id === b.id

function settledMark(request: StructuredAgentSessionLatestRequest | null): RequestMark | null {
  return request && request.turnState !== 'running' ? { kind: request.kind, id: request.id } : null
}

export class StructuredAgentSessionTurnCompletionFeed {
  private readonly subscribers = new TurnCompletionSubscriberRegistry()
  private readonly baselines = new Map<string, SessionBaseline>()
  private readonly promptHoldGate = new PromptHoldGate()

  constructor(private readonly deps: StructuredAgentSessionTurnCompletionFeedDeps) {}

  subscribe(subscriber: StructuredAgentSessionTurnCompletionSubscriber): () => void {
    this.subscribers.add(subscriber)
    subscriber.readsState?.(async (id) => {
      const state = this.deps.sessions.has(id) ? await this.deps.readStatusState(id) : null
      // A held end is not over: it reads as owing work until its hold settles.
      const held = state?.latestRequest && this.deps.switchHolds?.held(id, state.latestRequest.id)
      return held ? { ...state, owesWork: true } : state
    })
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
            latest.latestRequest ? this.turnHold(sessionId, latest, latest.latestRequest) : null,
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
    let settled = this.settledCompletion(sessionId, session, state, baseline)
    if (settled?.switch && request) {
      settled.completion.journalCursor = cursor
      this.parkSwitchEnd(sessionId, baseline, request, settled.completion)
      settled = null
    }
    if (settled) {
      const { completion, held, heard } = settled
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
    switch?: true
  } | null {
    const request = state.latestRequest
    if (request?.turnState === 'running') {
      // Clear on running so each running-to-settled transition can fire, even for a reused ID.
      baseline.settled = null
      baseline.held = null
      baseline.promptHolds.clearOwed()
      return null
    }
    if (state.owesWork) {
      baseline.promptHolds.clearOwed()
      return null
    }
    if (!request || sameMark(baseline.settled, request)) {
      return null
    }
    const now = this.deps.now()
    // Live work defers this end. One running workers hold is news now to those who hear held ends:
    // its words are sent with it. A continuing goal's is not, as its later turns finish the answer.
    const hold = this.turnHold(sessionId, state, request)
    if (hold) {
      // Not settled: the hold's release announces this end, once.
      if (hold === 'switch') {
        const failure = turnCompletionOf(sessionId, session, state, request.id, 'failure', now)
        return { completion: failure, switch: true }
      }
      if (hold === 'goal' || sameMark(baseline.held, request)) {
        return null
      }
      baseline.held = { kind: request.kind, id: request.id, heard: new Set() }
      return {
        completion: turnCompletionOf(sessionId, session, state, request.id, 'success', now),
        held: baseline.held.heard
      }
    }
    baseline.settled = settledMark(request)
    // No outcome means unknown; inferring success would alert on failures.
    if (!request.outcome) {
      return null
    }
    return {
      completion: turnCompletionOf(sessionId, session, state, request.id, request.outcome, now),
      ...(baseline.held && sameMark(baseline.held, request) ? { heard: baseline.held.heard } : {})
    }
  }

  private turnHold = (
    id: string,
    state: StructuredAgentSessionStatusState,
    request: StructuredAgentSessionLatestRequest
  ) =>
    structuredAgentSessionTurnHold(
      state,
      request,
      () => this.deps.readChildWork(id),
      () => this.deps.readAsyncQuestionsSkippedThrough?.(id),
      () => this.deps.switchHolds?.held(id, request.id) === true
    )

  /** Announced by its switch hold's release, even after a later message took the chat on; an
   *  end already announced, or a chat closed since, announces nothing. A later turn's settled
   *  mark is kept, so its end is never announced again. */
  private parkSwitchEnd(
    id: string,
    baseline: SessionBaseline,
    request: StructuredAgentSessionLatestRequest,
    completion: AgentSessionTurnCompletion
  ): void {
    this.deps.switchHolds?.parkEnd(id, request.id, () => {
      if (this.baselines.get(id) === baseline && !sameMark(baseline.settled, request)) {
        baseline.settled ??= settledMark(request)
        this.broadcast({ type: 'completion', completion }, 'all')
      }
    })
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
