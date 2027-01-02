// Derive attention edges on the host so background chats work without a renderer reader.
// Completion and prompt events are live-only; late subscribers receive no replay.

import { chatAwaitsPerson, chatTurnRunning } from './chat-turn-running'
import { structuredAgentSessionAwaitsAnswer } from '#shared/agent-session/view/structured-agent-session-async-questions'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentChildWorkLivenessCandidate } from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredAgentSessionLatestRequest } from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import {
  TurnCompletionSubscriberRegistry,
  type StructuredAgentSessionTurnCompletionSubscriber
} from './structured-agent-session-turn-completion-subscribers'
export type { StructuredAgentSessionTurnCompletionSubscriber }
import { structuredAgentSessionTurnHold } from './structured-agent-session-turn-hold'
import { ReopenedPrompts } from './structured-agent-session-reopened-prompts'
import { TurnReplyEnds } from './structured-agent-session-turn-reply-ends'
import {
  onlyQuestions,
  PromptHoldGate,
  sameMark,
  type SessionPromptHolds
} from './structured-agent-session-prompt-hold'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'
import type {
  StructuredAgentSessionStatusState,
  StructuredAgentSessionJournalProjection
} from './structured-agent-session-status-journal-projection'

type CompletionFeedCursor = { epoch: string; sequence: number }

type CompletionFeedSession = {
  journal: Pick<AgentSessionJournal, 'cursor' | 'isClosed'>
  params: { location: AgentSessionRecord['location'] }
  child?: { phase: 'starting' | 'ready' } | null
}

export type StructuredAgentSessionTurnCompletionFeedDeps = {
  sessions: ReadonlyMap<string, CompletionFeedSession>
  now: () => number
  /** Reuse this commit’s status projection so events identify the request shown in the row. */
  readStatusState: (
    sessionId: string,
    journal?: AgentSessionJournal
  ) => Promise<StructuredAgentSessionStatusState | null>
  /** Observes the chat again, however often it changes meanwhile. */
  reobserve: (sessionId: string) => void
  readChildWork: (sessionId: string) => readonly AgentChildWorkLivenessCandidate[] | undefined
  /** The person's Skip on the chat's async questions, saved on its record. */
  readAsyncQuestionsSkippedThrough?: (sessionId: string) => string | undefined
  /** True while an automatic account switch may take over this usage-limit cut. */
  switchHoldsEnd?: (
    sessionId: string,
    cut: HostUsageLimitCut | null | undefined
  ) => boolean | 'pending' | 'quiet' | 'moved'
}

type RequestMark = Pick<StructuredAgentSessionLatestRequest, 'kind' | 'id'>

/** Missing baseline makes first observation silent; settled/prompts track already-accounted edges. */
type SessionBaseline = CompletionFeedCursor & {
  settled: RequestMark | null
  // The end running workers hold, and the subscribers already told it.
  held: (RequestMark & { heard: Set<string> }) | null
  // Usage-limit cut held for an automatic switch; kept until the next turn starts so accepting the continuation does not expose the old failed turn.
  switchHeld?: (RequestMark & { cut: HostUsageLimitCut }) | null
  /** The last reply announced or kept quiet. A different one can still be news from an earlier turn. */
  announcedReplyId: string | null
  prompts: ReadonlySet<string>
  asksOnlyQuestions: boolean
  itemQuestion?: { notified: boolean }
  latestState: StructuredAgentSessionStatusState
  promptHolds: SessionPromptHolds
}

function settledMark(request: StructuredAgentSessionLatestRequest | null): RequestMark | null {
  return request && request.turnState !== 'running' ? { kind: request.kind, id: request.id } : null
}

/** Work found already done is never announced; a running turn's own reply still will be. */
function baselineReplyId(state: StructuredAgentSessionStatusState): string | null {
  return state.latestRequest?.turnState === 'running' && !state.withoutAssistantMessage
    ? null
    : (state.lastAssistantItemId ?? null)
}

export class StructuredAgentSessionTurnCompletionFeed {
  private readonly subscribers = new TurnCompletionSubscriberRegistry()
  private readonly baselines = new Map<string, SessionBaseline>()
  private readonly promptHoldGate = new PromptHoldGate(this.subscribers.approvalHolds)
  /** Hears each commit; an observation may cover several. */
  readonly replyEnds = new TurnReplyEnds(this.subscribers, () => this.deps.now())

  readonly reopened = new ReopenedPrompts(this.subscribers, this.promptHoldGate, () => this.deps)

  constructor(private readonly deps: StructuredAgentSessionTurnCompletionFeedDeps) {}

  subscribe(subscriber: StructuredAgentSessionTurnCompletionSubscriber): () => void {
    this.subscribers.add(subscriber)
    subscriber.readsState?.((id) => this.readObservedState(id))
    return () => this.unsubscribe(subscriber.id)
  }

  /** Capture before the item write awaits anything. A late notice can only mark its original turn. */
  captureQuestionNotice = (sessionId: string): (() => void) | undefined => {
    const baseline = this.baselines.get(sessionId)
    const request = baseline?.latestState.latestRequest
    if (!baseline || request?.kind !== 'turn' || request.turnState !== 'running') {
      return undefined
    }
    const question = (baseline.itemQuestion ??= { notified: false })
    return () => {
      question.notified = true
    }
  }

  private async readObservedState(
    id: string
  ): Promise<StructuredAgentSessionStatusState | 'overtaken' | null> {
    const state = this.deps.sessions.has(id) ? await this.deps.readStatusState(id) : null
    if (state) {
      const open = state.summary.openAsyncQuestion
      const skippedThrough = open && this.deps.readAsyncQuestionsSkippedThrough?.(id)
      return open && !structuredAgentSessionAwaitsAnswer(open, skippedThrough)
        ? { ...state, summary: { ...state.summary, openAsyncQuestion: undefined } }
        : state
    }
    const session = this.deps.sessions.get(id)
    // A closed journal's chat closes or reopens, which is told on its own.
    if (!session || session.journal.isClosed) {
      return null
    }
    this.deps.reobserve(id)
    return 'overtaken'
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
    this.replyEnds.forget(sessionId)
    this.reopened.forget(sessionId)
    this.subscribers.notifyClosed(sessionId)
  }

  /** Cancel pending prompt holds and block new ones once shutdown begins. */
  stopPromptHolds = (): void => (this.reopened.clear(), this.promptHoldGate.stop())

  /** Cancel pending prompt hold timers and drop baselines on host teardown. */
  clear(): void {
    this.stopPromptHolds()
    this.baselines.clear()
    this.replyEnds.clear()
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

  observeProjection(
    sessionId: string,
    projection: Pick<StructuredAgentSessionJournalProjection, 'epoch' | 'sequence' | 'state'> & {
      usageLimitCut?: HostUsageLimitCut | null
      signedOutContinue?: HostUsageLimitCut | null
    },
    options?: { historical?: boolean }
  ): void {
    const session = this.deps.sessions.get(sessionId)
    if (!session) {
      return
    }
    const { epoch, sequence, state } = projection
    const cut = projection.signedOutContinue ?? projection.usageLimitCut ?? null
    this.observeState(sessionId, session, { epoch, sequence }, state, options, cut)
  }

  private observeState(
    sessionId: string,
    session: CompletionFeedSession,
    cursor: CompletionFeedCursor,
    state: StructuredAgentSessionStatusState,
    options?: { historical?: boolean },
    usageLimitCut: HostUsageLimitCut | null = null
  ): void {
    if (this.subscribers.hasObserved()) {
      this.subscribers.notifyObserved(sessionId, chatTurnRunning(state), chatAwaitsPerson(state))
    }
    const { location: scope } = session.params
    // Before the newest turn's own news, so ends are told in order.
    this.replyEnds.observe(sessionId, scope, cursor, state, options)
    this.reopened.observe({ scope, sessionId, journalCursor: cursor }, state)
    const request = state.latestRequest
    const prompts = new Set(state.pendingPromptIds)
    const asksOnlyQuestions = state.summary.attentionAsksOnlyQuestions === true
    const baseline = this.baselines.get(sessionId)
    if (!baseline || options?.historical || [...baseline.prompts].some((id) => !prompts.has(id))) {
      // The cursor bounds the settlement to prompts raised by then.
      const { pendingPromptIds } = state
      this.subscribers.notifyState({ scope, sessionId, pendingPromptIds, journalCursor: cursor })
    }
    if (!baseline || options?.historical) {
      this.promptHoldGate.delete(baseline?.promptHolds)
      const next: SessionBaseline = {
        ...cursor,
        settled: settledMark(request),
        held: null,
        announcedReplyId: baselineReplyId(state),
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
          broadcastPromptAware: (event, heard, replyId) => {
            if (replyId) {
              next.announcedReplyId = replyId
            }
            this.subscribers.broadcast(event, 'prompt-aware', heard, next.prompts.size === 1)
          },
          broadcastRaisedTogether: (event) => this.subscribers.broadcast(event, 'raised-together')
        })
      }
      this.baselines.set(sessionId, next)
      return
    }
    if (baseline.epoch !== cursor.epoch || cursor.sequence < baseline.sequence) {
      // Rewind/import changes identity without a provider edge; silently replace the baseline.
      baseline.promptHolds.clear()
      baseline.itemQuestion = undefined
      baseline.epoch = cursor.epoch
      baseline.sequence = cursor.sequence
      baseline.settled = settledMark(request)
      baseline.held = null
      baseline.announcedReplyId = baselineReplyId(state)
      baseline.prompts = prompts
      baseline.asksOnlyQuestions = asksOnlyQuestions
      baseline.latestState = state
      return
    }
    const previous = baseline.latestState.latestRequest
    if (
      baseline.itemQuestion &&
      (!request ||
        !sameMark(previous, request) ||
        previous?.startedAt !== request.startedAt ||
        (previous?.turnState !== 'running' && request.turnState === 'running'))
    ) {
      baseline.itemQuestion = undefined
    }
    baseline.sequence = cursor.sequence
    const raised = state.pendingPromptIds.filter((id) => !baseline.prompts.has(id))
    baseline.prompts = prompts
    baseline.asksOnlyQuestions = asksOnlyQuestions
    baseline.latestState = state
    const settled = this.settledCompletion(sessionId, session, state, baseline, usageLimitCut)
    if (settled) {
      const { completion, held, heard } = settled
      completion.journalCursor = cursor
      this.replyEnds.announced(sessionId, completion.turnId)
      const restatesPrompt = completion.awaitingUser === true && completion.outcome === 'success'
      const audience = held ? 'held-aware' : restatesPrompt ? 'legacy' : 'all'
      // A held end goes only to those who hear held ends, and not to them again once announced.
      this.subscribers.broadcast({ type: 'completion', completion }, audience, held ?? heard)
      if (!held && !restatesPrompt) {
        if (!state.quiet || state.lastAssistantItemId) {
          baseline.announcedReplyId = state.lastAssistantItemId ?? null
        }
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
        ? { owed: { ...settled, mark: baseline.settled, replyId: state.lastAssistantItemId } }
        : {})
    })
  }

  private settledCompletion(
    sessionId: string,
    session: CompletionFeedSession,
    state: StructuredAgentSessionStatusState,
    baseline: SessionBaseline,
    usageLimitCut: HostUsageLimitCut | null
  ): { completion: AgentSessionTurnCompletion; held?: Set<string>; heard?: Set<string> } | null {
    const request = state.latestRequest
    if (request?.turnState === 'running') {
      // Clear on running so each running-to-settled transition can fire, even for a reused ID.
      baseline.settled = null
      baseline.held = null
      baseline.switchHeld = null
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
    const switchCut =
      usageLimitCut ??
      (sameMark(baseline.switchHeld ?? null, request) ? baseline.switchHeld!.cut : null)
    const hold = structuredAgentSessionTurnHold(
      state,
      request,
      () => this.deps.readChildWork(sessionId),
      () => this.deps.readAsyncQuestionsSkippedThrough?.(sessionId),
      () => switchCut !== null && Boolean(this.deps.switchHoldsEnd?.(sessionId, switchCut))
    )
    if (hold) {
      baseline.switchHeld =
        hold === 'switch' && switchCut !== null
          ? { kind: request.kind, id: request.id, cut: switchCut }
          : baseline.switchHeld
      if (hold === 'goal' || hold === 'switch' || sameMark(baseline.held, request)) {
        return null
      }
      baseline.held = { kind: request.kind, id: request.id, heard: new Set() }
      const completion = this.completionOf(
        sessionId,
        session,
        state,
        request.id,
        'success',
        baseline
      )
      return { completion, held: baseline.held.heard }
    }
    baseline.settled = settledMark(request)
    return request.outcome
      ? {
          completion: this.completionOf(
            sessionId,
            session,
            state,
            request.id,
            request.outcome,
            baseline
          ),
          ...(baseline.held && sameMark(baseline.held, request)
            ? { heard: baseline.held.heard }
            : {})
        }
      : null
  }

  private completionOf(
    sessionId: string,
    session: CompletionFeedSession,
    state: StructuredAgentSessionStatusState,
    turnId: string,
    outcome: AgentSessionTurnCompletion['outcome'],
    baseline: SessionBaseline
  ): AgentSessionTurnCompletion {
    const withoutAssistantMessage =
      state.quiet ||
      state.quietAnswer ||
      (state.withoutAssistantMessage &&
        (!state.lastAssistantItemId || state.lastAssistantItemId === baseline.announcedReplyId))
    const { lastAssistantMessage } = state.summary
    return {
      scope: session.params.location,
      sessionId,
      turnId,
      outcome,
      completedAt: this.deps.now(),
      ...(outcome === 'failure' && state.latestRequest?.settledAt !== undefined
        ? { requestSettledAt: state.latestRequest.settledAt }
        : {}),
      ...(state.summary.status === 'attention'
        ? {
            awaitingUser: true as const,
            ...onlyQuestions(state.summary.attentionAsksOnlyQuestions)
          }
        : {}),
      ...(state.turnFailure ? { failure: state.turnFailure } : {}),
      ...(withoutAssistantMessage ? { withoutAssistantMessage: true as const } : {}),
      ...(!withoutAssistantMessage && lastAssistantMessage ? { lastAssistantMessage } : {}),
      ...(state.quiet || (outcome === 'success' && baseline.itemQuestion?.notified)
        ? { quiet: true as const }
        : {})
    }
  }
}
