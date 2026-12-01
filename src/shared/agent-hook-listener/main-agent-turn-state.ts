import type { AgentStatusState } from '../agent-status/contracts/agent-status-types'
import type { AgentTurnOutcome } from '../agent-status/lifecycle/agent-turn-outcome'
import type { AgentTurnFailure } from '../agent-status/lifecycle/main-agent-status'

/** The Claude main agent's own turn record, published on every row as `mainAgent`. */
export type ClaudeLeadTurnState = {
  state: AgentStatusState
  /** A known background task opened this foreground finishing turn. */
  taskWakeupTurn?: true
  /** Who started the current turn, through its end; a person's prompt in it wins. Unknown until its prompt event. */
  turnOrigin?: 'person' | 'task-wakeup'
  /** Done-turn verdict from provider, inferred cancellation or persisted seed; the fold reads cancellation as interrupted. */
  outcome?: AgentTurnOutcome
  /** On a `failure` outcome: Claude's StopFailure `error` (`rate_limit`) and its message. */
  failure?: AgentTurnFailure
  /** When `state` first appeared; the main agent's own clock, distinct from the gated row's. */
  stateStartedAt: number
  /** Only the waiting child's next activity may clear its card; sibling churn cannot. */
  waitingAgentId?: string
  /** Tool call that owns the wait; late completions from parallel sibling tools must not dismiss its card. */
  waitingToolUseId?: string
  /** End time retained while background work holds working, then repeated on all-clear done. */
  turnCompletedAt?: number
  /** The person's turn ended while work held the pane open and no one announced it; the next turn carries that news. */
  untoldEnd?: true
  /** That end time, held because the turn's late prompt event has not said whether a task wakeup started it. */
  unclassifiedTurnCompletedAt?: number
  /** The prompt id of the turn whose end this record holds, so a repeated end of that turn is recognized. */
  endedTurnId?: string
  /** Which boundary event recorded `endedTurnId`, so StopFailure after Stop is not mistaken for a repeat. */
  endedTurnEvent?: 'Stop' | 'StopFailure'
  /** Claude hook model. Later events that omit it keep the last reported value. */
  model?: string
  /** Restore the lead state displaced by a child wait; inventing working cannot later fold back to done. */
  stateBeforeWait?: Pick<
    ClaudeLeadTurnState,
    | 'state'
    | 'outcome'
    | 'failure'
    | 'stateStartedAt'
    | 'turnCompletedAt'
    | 'unclassifiedTurnCompletedAt'
    | 'endedTurnId'
    | 'endedTurnEvent'
    | 'taskWakeupTurn'
    | 'turnOrigin'
  >
}

/** When the main agent's own turn last ended, while it has not started another. */
export function mainAgentIdleSince(
  record: Pick<ClaudeLeadTurnState, 'state' | 'stateStartedAt'> | undefined
): number | undefined {
  return record?.state === 'done' ? record.stateStartedAt : undefined
}

/** Root-only Codex state; child waits live on roster entries and affect only the combined fold. */
export type CodexLeadTurnState = {
  state: 'working' | 'waiting' | 'done'
  /** Inferred/persisted verdict; Codex Stop carries none. */
  outcome?: AgentTurnOutcome
  /** When `state` first appeared; the root's own clock, published as `mainAgent.stateStartedAt`. */
  stateStartedAt: number
  model?: string
  /** Execution-host-only identity of the root session and turn whose rollout end can be replayed as Stop. */
  sessionId?: string
  turnId?: string
}

/** A turn keeps its origin and untold end through state changes until an event that starts a turn sets them anew. */
export function carriedClaudeLeadTurnFields(
  previous: ClaudeLeadTurnState | undefined,
  next: Partial<Pick<ClaudeLeadTurnState, 'turnOrigin' | 'untoldEnd'>>,
  nextState: ClaudeLeadTurnState['state']
): Pick<ClaudeLeadTurnState, 'turnOrigin' | 'untoldEnd'> {
  // Restoring the turn a wait displaced keeps a person's claim made during the wait.
  const turnOrigin =
    previous?.turnOrigin === 'person' && next === previous.stateBeforeWait
      ? 'person'
      : 'turnOrigin' in next
        ? next.turnOrigin
        : previous?.turnOrigin
  // An untold end lasts until the lead works again; child waits and restatements keep it.
  const untoldEnd =
    'untoldEnd' in next ? next.untoldEnd : nextState === 'working' ? undefined : previous?.untoldEnd
  return { ...(turnOrigin ? { turnOrigin } : {}), ...(untoldEnd ? { untoldEnd } : {}) }
}
