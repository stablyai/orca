import type { Id, Ticket } from './records'
import type { RunSession } from './runner'

/** A run the code watchdog could not resolve: the ticket is already in Needs you. */
export type RunFailure = {
  ticketId: Id
  /** The step that failed, or null when the run failed outside a step. */
  step: string | null
  /** The runner's outcome kind, or 'error' when the run threw. */
  kind: 'crash' | 'blocked' | 'unknown' | 'error' | 'cannot-tell'
  reason: string
  /** Read for the agent's last terminal output; null when there was none. */
  session: RunSession | null
  /** False when an agent may still be alive or a person must answer: triage then only diagnoses. */
  mayRequeue: boolean
}

/**
 * The only things triage can do. Retry and requeue put the ticket back in the queue; nothing
 * here merges, deploys, approves a gate or touches an environment.
 */
export type TriageVerdict = {
  action: 'retry' | 'requeue' | 'diagnose'
  diagnosis: string
  /** For retry: what the next run should do differently. */
  fix?: string
  /** For diagnose: one concise line for the org lead agent. */
  leadMessage?: string
}

export type TriageBrief = {
  failure: Omit<RunFailure, 'session'>
  ticket: Ticket
  comments: unknown[]
  history: unknown[]
  /** The last lines the agent's terminal printed, when the runner can read them. */
  terminal: string | null
  /** The organisation's triage instructions: its `triage` role, or the built-in ones. */
  guidance: string
  /** The role's model; the agent's default when absent. */
  model?: string
}

export type TriageReply = { verdict: TriageVerdict; cost: number }

/** A triage that gave no usable verdict but still says what it cost. */
export class TriageFailedError extends Error {
  constructor(
    message: string,
    readonly cost: number
  ) {
    super(message)
    this.name = 'TriageFailedError'
  }
}

export type TriageAgent = {
  triage: (brief: TriageBrief, signal: AbortSignal) => Promise<TriageReply>
}

/** Where a failure triage could not fix is reported, besides the ticket itself. */
export type TriageLead = {
  tell: (ticket: Ticket, message: string) => Promise<void>
}

export type Triage = {
  /** Never throws and never waits for the agent: a failed run must not be held up. */
  escalate: (failure: RunFailure, workflowName: string | null) => void
  /** Aborts agents at work and waits for what they did to be recorded. */
  stop: () => Promise<void>
}
