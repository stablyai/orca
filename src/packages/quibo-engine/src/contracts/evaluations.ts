import type { Actor, Id, Timestamp } from './records'

export type RequirementVerdict = 'met' | 'partly' | 'not-met' | 'cannot-tell'

/** Written by a model that read untrusted text: show it as plain text only. */
export type EvaluatedRequirement = {
  requirement: string
  verdict: RequirementVerdict
  /** A file or a short quote; empty when it gave none. */
  evidence: string
}

export type EvaluationAnswer = { requirements: EvaluatedRequirement[]; summary: string }

export type TicketEvaluation = EvaluationAnswer & {
  /** From 0 to 1, computed from the verdicts. Null when none of them could be told. */
  score: number | null
  prNumber: number
  /** The merge commit it describes. */
  commitSha: string
  model: string | null
  costUsd: number | null
  /** The ticket or the diff was cut before the agent read it. */
  partial: boolean
  evaluatedAt: Timestamp
}

/** The ticket's last evaluation, when it did not end in a result. */
export type EvaluationRun =
  | { status: 'running'; at: Timestamp }
  | { status: 'failed' | 'over-budget'; at: Timestamp; reason: string }

export type EvaluationBrief = {
  ticket: { title: string; body: string }
  comments: string[]
  pullRequest: { number: number; files: string[]; diff: string }
  /** Tells the agent that it sees only a part. */
  partial: boolean
}

export type EvaluationReply = {
  answer: EvaluationAnswer
  cost: number | null
  model: string | null
}

export type EvaluationAgent = {
  evaluate: (brief: EvaluationBrief, signal: AbortSignal) => Promise<EvaluationReply>
}

export type EvaluationService = {
  /**
   * Starts a paid evaluation of one done ticket and returns without waiting for it. A full budget
   * is an `over-budget` answer; a ticket that cannot be evaluated throws.
   */
  start: (actor: Actor, ticketId: Id) => Promise<EvaluationRun>
}
