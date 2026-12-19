import type { Id, Project, Ticket, WorkflowStep } from './records'

export type RunRequest = {
  ticket: Ticket
  project: Project
  step: WorkflowStep
  claimNumber: number
  /** Must be true before any push. */
  holdsClaim: () => Promise<boolean>
}

export type RunSession = { id: Id; ticketId: Id; workspacePath: string | null }

/** 'cannot-tell' is never treated as dead. */
export type SessionState = 'live' | 'dead' | 'cannot-tell'

export type RunOutcome =
  | { kind: 'done'; cost: number; summary: string }
  | { kind: 'blocked'; cost: number; reason: string }
  | { kind: 'crash'; cost: number; reason: string }
  | { kind: 'unknown'; cost: number; reason: string }

export type RunnerHost = {
  start: (request: RunRequest) => Promise<RunSession>
  /** Stays pending while the run hangs. */
  outcome: (session: RunSession) => Promise<RunOutcome>
  state: (session: RunSession) => Promise<SessionState>
  /** Sessions this host still knows about, for recovery after a restart. */
  sessions: () => Promise<RunSession[]>
  stop: (session: RunSession) => Promise<void>
  /** Keeps uncommitted and unpushed work; never deletes a folder workspace. */
  cleanup: (session: RunSession) => Promise<void>
}
