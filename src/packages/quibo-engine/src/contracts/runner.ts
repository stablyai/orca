import type { RunEnvironment } from '../environments'
import type { Id, Project, Ticket, Timestamp, WorkflowStep } from './records'

export type RunRequest = {
  ticket: Ticket
  project: Project
  step: WorkflowStep
  claimNumber: number
  /** Whose own tokens override the org's for this run; null when no member owns the host. */
  memberId?: Id | null
  /** Must be true before any push. */
  holdsClaim: () => Promise<boolean>
  /** Only this step's environment; null when the step has none. */
  environment?: RunEnvironment | null
}

export type RunSession = { id: Id; ticketId: Id; workspacePath: string | null }

/** 'cannot-tell' is never treated as dead. */
export type SessionState = 'live' | 'dead' | 'cannot-tell'

export type SessionInspection = {
  /** 'none' when the session never had a workspace on disk. */
  workspace: 'present' | 'missing' | 'unknown' | 'none'
  /** Null when the runner cannot say. */
  lastProgressAt: Timestamp | null
}

export type RunOutcome =
  | { kind: 'done'; cost: number; summary: string }
  | { kind: 'blocked'; cost: number; reason: string }
  | { kind: 'crash'; cost: number; reason: string }
  /** The runner's account is out of subscription usage. Null reset when it did not say. */
  | {
      kind: 'usage-limit'
      cost: number
      reason: string
      resetsAt: Timestamp | null
      /** IANA zone the reset was stated in (else the runner host's), for showing it as written. */
      resetZone?: string
    }
  | { kind: 'unknown'; cost: number; reason: string }

export type RunnerHost = {
  start: (request: RunRequest) => Promise<RunSession>
  /** Takes back the agent an earlier engine run started for this request, or null. */
  adopt?: (request: RunRequest) => Promise<RunSession | null>
  /** Stays pending while the run hangs. */
  outcome: (session: RunSession) => Promise<RunOutcome>
  state: (session: RunSession) => Promise<SessionState>
  inspect?: (session: RunSession) => Promise<SessionInspection>
  /** The last lines the agent's terminal printed, or null when they cannot be read. */
  tail?: (session: RunSession) => Promise<string | null>
  /** Sessions this host still knows about, for recovery after a restart. */
  sessions: () => Promise<RunSession[]>
  stop: (session: RunSession) => Promise<void>
  /** Keeps uncommitted and unpushed work and says why; never deletes a folder workspace. */
  cleanup: (session: RunSession) => Promise<string | null>
}
