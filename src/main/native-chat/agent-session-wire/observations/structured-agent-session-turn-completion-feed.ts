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
import type { TurnCompletionAudience } from './structured-agent-session-turn-completion-audience'
import { TurnCompletionSubscriberRegistry } from './structured-agent-session-turn-completion-subscribers'
import { structuredAgentSessionTurnHold } from './structured-agent-session-turn-hold'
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
}

type RequestMark = Pick<StructuredAgentSessionLatestRequest, 'kind' | 'id'>

/** Missing baseline makes first observation silent; settled/prompts track already-accounted edges. */
type SessionBaseline = CompletionFeedCursor & {
  settled: RequestMark | null
  // The end running workers hold, and the subscribers already told it.
  held: (RequestMark & { heard: Set<string> }) | null
  prompts: ReadonlySet<string>
  asksOnlyQuestions: boolean
  // Prompts whose edge is still held, and the settled end prompt-aware subscribers wait on them for.
  holding: Set<string>
  owed: { mark: RequestMark; completion: AgentSessionTurnCompletion; heard?: Set<string> } | null
}

// Why 1 s: Claude withdraws a request the user's own PermissionRequest hook allowed 2-350 ms after asking.
const PROMPT_ATTENTION_HOLD_MS = 1_000

const onlyQuestions = (flag: boolean | undefined) =>
  flag ? { asksOnlyQuestions: true as const } : {}

const sameMark = (a: RequestMark | null, b: RequestMark) => a?.kind === b.kind && a.id === b.id

function settledMark(request: StructuredAgentSessionLatestRequest | null): RequestMark | null {
  return request && request.turnState !== 'running' ? { kind: request.kind, id: request.id } : null
}

export class StructuredAgentSessionTurnCompletionFeed {
  private readonly subscribers = new TurnCompletionSubscriberRegistry()
  private readonly baselines = new Map<string, SessionBaseline>()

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
    this.baselines.delete(sessionId)
    this.subscribers.notifyClosed(sessionId)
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
      this.baselines.set(sessionId, {
        ...cursor,
        settled: settledMark(request),
        held: null,
        prompts,
        asksOnlyQuestions,
        holding: new Set(),
        owed: null
      })
      return
    }
    if (baseline.epoch !== cursor.epoch || cursor.sequence < baseline.sequence) {
      // Rewind/import changes identity without a provider edge; silently replace the baseline.
      baseline.epoch = cursor.epoch
      baseline.sequence = cursor.sequence
      baseline.settled = settledMark(request)
      baseline.held = null
      baseline.prompts = prompts
      baseline.asksOnlyQuestions = asksOnlyQuestions
      baseline.holding = new Set()
      baseline.owed = null
      return
    }
    baseline.sequence = cursor.sequence
    const raised = state.pendingPromptIds.filter((id) => !baseline.prompts.has(id))
    baseline.prompts = prompts
    baseline.asksOnlyQuestions = asksOnlyQuestions
    const settled = this.settledCompletion(sessionId, session, state, baseline)
    if (settled) {
      const { completion, held, heard } = settled
      completion.journalCursor = cursor
      const restatesPrompt = completion.awaitingUser === true && completion.outcome === 'success'
      const audience = held ? 'held-aware' : restatesPrompt ? 'legacy' : 'all'
      // A held end goes only to those who hear held ends, and not to them again once announced.
      this.broadcast({ type: 'completion', completion }, audience, held ?? heard)
      if (!held && !restatesPrompt) {
        return
      }
    }
    // Only ids a timer below releases; prompt-aware subscribers take a settled end from a prompt edge.
    const holding = baseline.holding
    raised.forEach((id) => holding.add(id))
    const allHeld = state.pendingPromptIds.every((id) => holding.has(id))
    if (settled && !settled.held && baseline.settled && allHeld) {
      baseline.owed = { ...settled, mark: baseline.settled }
    }
    if (raised.length === 0) {
      return
    }
    const prompt = {
      scope: session.params.location,
      sessionId,
      journalCursor: cursor,
      raisedAt: this.deps.now()
    }
    // Only a prompt still pending after the hold is news; one withdrawn or answered by then never alerts.
    setTimeout(() => {
      // Every rewind replaces `holding`, so a callback from before one stays silent.
      if (this.baselines.get(sessionId) !== baseline || baseline.holding !== holding) {
        return
      }
      raised.forEach((id) => holding.delete(id))
      const promptId = raised.find((id) => baseline.prompts.has(id))
      if (promptId !== undefined) {
        baseline.owed = null
        const news = { ...prompt, promptId, ...onlyQuestions(baseline.asksOnlyQuestions) }
        this.broadcast({ type: 'prompt', prompt: news }, 'prompt-aware')
      } else if (holding.size === 0) {
        this.deliverOwed(baseline)
      }
    }, PROMPT_ATTENTION_HOLD_MS).unref?.()
  }

  /** The settled end prompt-aware subscribers missed because its prompts all left inside the hold. */
  private deliverOwed(baseline: SessionBaseline): void {
    const owed = baseline.owed
    baseline.owed = null
    if (owed && sameMark(baseline.settled, owed.mark)) {
      // Its prompts are gone: it says what waits now, not what waited when the turn settled.
      const { awaitingUser: _, asksOnlyQuestions: __, ...completion } = owed.completion
      const now =
        baseline.prompts.size > 0
          ? { awaitingUser: true as const, ...onlyQuestions(baseline.asksOnlyQuestions) }
          : {}
      const edge = { type: 'completion' as const, completion: { ...completion, ...now } }
      this.broadcast(edge, 'prompt-aware', owed.heard)
    }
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
  } | null {
    const request = state.latestRequest
    if (request?.turnState === 'running') {
      // Clear on running so each running-to-settled transition can fire, even for a reused ID.
      baseline.settled = null
      baseline.held = null
      baseline.owed = null
      return null
    }
    if (state.owesWork) {
      baseline.owed = null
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
    const hold = structuredAgentSessionTurnHold(
      state,
      request,
      () => this.deps.readChildWork(sessionId),
      () => this.deps.readAsyncQuestionsSkippedThrough?.(sessionId)
    )
    if (hold) {
      if (hold === 'goal' || sameMark(baseline.held, request)) {
        return null
      }
      baseline.held = { kind: request.kind, id: request.id, heard: new Set() }
      return {
        completion: this.completionOf(sessionId, session, state, request.id, 'success'),
        held: baseline.held.heard
      }
    }
    baseline.settled = settledMark(request)
    // No outcome means unknown; inferring success would alert on failures.
    if (!request.outcome) {
      return null
    }
    return {
      completion: this.completionOf(sessionId, session, state, request.id, request.outcome),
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
