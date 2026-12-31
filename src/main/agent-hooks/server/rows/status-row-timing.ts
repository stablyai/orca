import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { isNewTurnEvent } from '#shared/agent-hook-listener/provider-event-routing'
import { CLAUDE_LATE_PROMPT_SUBMIT_EVENT } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-prompt-turn-order'
import { previousCodexTurnContext } from '#shared/agent-hook-listener/providers/codex/codex-session-start'
import { reduceHostTurnEnd } from '#shared/agent-hook-listener/state/agent-hook-turn-end-timing'
import type {
  AgentStatusObservation,
  AgentStatusObservationOrigin,
  AgentStatusObservationSequencer
} from '#shared/agent-status/contracts/agent-status-observation'
import {
  sameAgentStatusSessionOwner,
  sameAgentStatusTerminalOwner
} from '#shared/agent-status/identity/agent-status-terminal-owner'
import { mainAgentState } from '#shared/agent-status/lifecycle/main-agent-status'
import { isCommandCodeNewTurnWhileWorking } from '#shared/agent-status/output/command-code-turn-boundary'
import { movePaneEntry } from '../persistence/revisioned-map'
import { leadReplyOf, withAcceptedReply } from './accepted-reply'
import { type EnrichedAgentHookEventPayload, isServerRow } from './status-row-types'

// Evicting remembered evidence makes later replay fall back to its arrival time.
const MAX_REMEMBERED_EVIDENCE_OBSERVATIONS = 1024

/** A harness may open a turn without submitting a prompt. Tool hooks can repeat the last prompt. */
function promptTiming(
  previous: EnrichedAgentHookEventPayload | undefined,
  event: AgentHookEventPayload,
  at: number
) {
  const prior =
    previous &&
    previous.payload.agentType === event.payload.agentType &&
    sameAgentStatusSessionOwner(previous, event)
      ? previous
      : undefined
  const samePrompt = prior?.payload.prompt === event.payload.prompt
  const key = event.promptInteractionKey
  const lateSubmit =
    event.source === 'claude' &&
    event.hookEventName === CLAUDE_LATE_PROMPT_SUBMIT_EVENT &&
    key !== undefined &&
    key === event.providerPromptId
  const submitted =
    (event.hasExplicitPrompt || lateSubmit) &&
    !event.isReplay &&
    !event.providerSessionOnly &&
    event.toolAgentId === undefined &&
    !event.payload.commandOnly &&
    event.payload.prompt.trim() &&
    (key && prior?.promptInteractionKey
      ? key !== prior.promptInteractionKey
      : lateSubmit ||
        !samePrompt ||
        (event.source && isNewTurnEvent(event.source, event.hookEventName)))
  return {
    personSentAt: submitted ? at : prior?.personSentAt,
    promptInteractionKey: key ?? (samePrompt ? prior?.promptInteractionKey : undefined)
  }
}

/** Only live main-agent turn boundaries establish a start; replay and child events preserve it. */
function resolveTurnStartedAt(
  previous: EnrichedAgentHookEventPayload | undefined,
  payload: AgentHookEventPayload,
  at: number
): number | undefined {
  if (
    payload.source !== undefined &&
    payload.toolAgentId === undefined &&
    payload.isReplay !== true &&
    payload.providerSessionOnly !== true &&
    (payload.opensTurn === true || isNewTurnEvent(payload.source, payload.hookEventName)) &&
    !(
      payload.source === 'codex' &&
      payload.hookEventName === 'SessionStart' &&
      !payload.hasExplicitPrompt
    )
  ) {
    return payload.payload.sessionBoundary === true ? undefined : at
  }
  // An undated return to work cannot inherit the completed turn's start.
  if (
    previous &&
    mainAgentState(previous.payload) === 'done' &&
    mainAgentState(payload.payload) !== 'done'
  ) {
    return undefined
  }
  return previous?.turnStartedAt
}

/** Dates each accepted row: its state, its turn, and the evidence it rests on. */
export class StatusRowTiming {
  private readonly turnCompletedAtByPaneKey = new Map<string, number>()
  // Transport clears remove rows, but replay must retain evidence age rather than renew it.
  private readonly evidenceObservedAtByPaneKey = new Map<string, number>()

  constructor(
    private readonly rows: HookListenerState['lastStatusByPaneKey'],
    private readonly observations: AgentStatusObservationSequencer
  ) {}

  /** Producer clocks date evidence and state; receivedAt retains delivery order. */
  attach(
    payload: AgentHookEventPayload,
    now = Date.now(),
    observedAt?: number,
    /** The stored row is an ended agent's: its timing is not this run's. */
    freshRun = false
  ): EnrichedAgentHookEventPayload {
    // Only live submissions open a new turn; cached starts restate historical context.
    if (
      !payload.isReplay &&
      (payload.hookEventName === 'UserPromptSubmit' ||
        payload.hasExplicitPrompt === true ||
        payload.opensTurn === true)
    ) {
      this.turnCompletedAtByPaneKey.delete(payload.paneKey)
    }
    const row = freshRun ? undefined : this.rows.get(payload.paneKey)
    const previous = row && isServerRow(row) ? row : undefined
    const previousTurn = previousCodexTurnContext(previous, payload)
    const commandCodeNewTurn =
      previous !== undefined &&
      isCommandCodeNewTurnWhileWorking({
        agentType: payload.payload.agentType,
        previousState: previous.payload.state,
        incomingState: payload.payload.state,
        previousPrompt: previous.payload.prompt,
        incomingPrompt: payload.payload.prompt,
        hasExplicitPrompt: payload.hasExplicitPrompt,
        previousPromptInteractionKey: previous.promptInteractionKey,
        incomingPromptInteractionKey: payload.promptInteractionKey
      })
    const stateStartedAt =
      previousTurn && previousTurn.payload.state === payload.payload.state && !commandCodeNewTurn
        ? previousTurn.stateStartedAt
        : (observedAt ?? now)
    const turnStartedAt = resolveTurnStartedAt(previousTurn, payload, observedAt ?? now)
    // Relay rows carry their execution host's turn-end evidence.
    const { hostTurn, ...turnEnd } = reduceHostTurnEnd(
      previousTurn,
      payload,
      observedAt ?? now,
      payload.connectionId === null
    )
    const {
      stopHookActive: _stopHookActive,
      nativeTurnKey: _nativeTurnKey,
      opensTurn: _opensTurn,
      turnEndedAt: _turnEndedAt,
      turnEndDisposition: _turnEndDisposition,
      hostTurn: _hostTurn,
      replyCandidate: _replyCandidate,
      ...event
    } = payload
    return withAcceptedReply(
      {
        ...event,
        receivedAt: now,
        evidenceObservedAt: observedAt ?? this.resolveEvidenceObservedAt(payload, previous, now),
        stateStartedAt,
        // Producers cannot declare a main-agent turn start.
        turnStartedAt,
        ...promptTiming(previousTurn, payload, observedAt ?? now),
        ...turnEnd,
        ...(hostTurn ? { hostTurn } : {})
      },
      previousTurn,
      leadReplyOf(payload),
      !!previousTurn && sameAgentStatusTerminalOwner(previousTurn, payload)
    )
  }

  /** Replay keeps evidence age separate from arrival order; unknown age falls back to now. */
  private resolveEvidenceObservedAt(
    payload: AgentHookEventPayload,
    previous: EnrichedAgentHookEventPayload | undefined,
    now: number
  ): number {
    const remembered =
      previous?.evidenceObservedAt ?? this.evidenceObservedAtByPaneKey.get(payload.paneKey)
    const observedAt = payload.isReplay === true && remembered !== undefined ? remembered : now
    this.evidenceObservedAtByPaneKey.delete(payload.paneKey)
    this.evidenceObservedAtByPaneKey.set(payload.paneKey, observedAt)
    while (this.evidenceObservedAtByPaneKey.size > MAX_REMEMBERED_EVIDENCE_OBSERVATIONS) {
      const oldest = this.evidenceObservedAtByPaneKey.keys().next().value
      if (typeof oldest !== 'string') {
        break
      }
      this.evidenceObservedAtByPaneKey.delete(oldest)
    }
    return observedAt
  }

  /** Sequence every ingress with runtime provenance; `evidence` is what arrived when the row keeps another origin. */
  stamp(
    payload: AgentHookEventPayload,
    origin: AgentStatusObservationOrigin,
    observedAt: number,
    evidence = origin
  ): AgentStatusObservation {
    return this.observations.observe(payload.paneKey, {
      origin,
      observedAt,
      // Use provider classifiers; boundary event names vary.
      boundary:
        payload.opensTurn === true ||
        (payload.source !== undefined && isNewTurnEvent(payload.source, payload.hookEventName)),
      kind: payload.providerSessionOnly
        ? 'identity-only'
        : // Replay and OSC restate status rather than establish a fresh transition.
          payload.isReplay === true || evidence === 'osc'
          ? 'snapshot'
          : 'transition'
    })
  }

  noteTurnCompleted(paneKey: string, turnCompletedAt: number | undefined): void {
    if (typeof turnCompletedAt === 'number' && Number.isFinite(turnCompletedAt)) {
      this.turnCompletedAtByPaneKey.set(paneKey, turnCompletedAt)
    }
  }

  turnCompletedAt(paneKey: string): number | undefined {
    return this.turnCompletedAtByPaneKey.get(paneKey)
  }

  forgetTurn(paneKey: string): void {
    this.turnCompletedAtByPaneKey.delete(paneKey)
  }

  forgetPane(paneKey: string): void {
    this.turnCompletedAtByPaneKey.delete(paneKey)
    this.evidenceObservedAtByPaneKey.delete(paneKey)
  }

  movePane(from: string, toPaneKey: string): void {
    movePaneEntry(this.turnCompletedAtByPaneKey, from, toPaneKey)
    movePaneEntry(this.evidenceObservedAtByPaneKey, from, toPaneKey)
  }

  clear(): void {
    this.turnCompletedAtByPaneKey.clear()
    this.evidenceObservedAtByPaneKey.clear()
  }
}
