import type { RunEnvironment } from '../environments'
import type { Id, Project, Ticket, Timestamp, WorkflowStep } from './records'
import type { RunUsage, SessionUsage } from './usage'

export type RunRequest = {
  ticket: Ticket
  project: Project
  step: WorkflowStep
  claimNumber: number
  /** Above 1 when the step runs again; each round gets a session of its own. */
  round?: number
  /** Written by the engine, for the end of the prompt. */
  sections?: string[]
  /** Whose own tokens override the org's for this run; null when no member owns the host. */
  memberId?: Id | null
  /** Must be true before any push. */
  holdsClaim: () => Promise<boolean>
  /** Says on the ticket why a finished run is not delivered yet. */
  reportWaiting?: (reason: string) => Promise<void>
  /** Only this step's environment; null when the step has none. */
  environment?: RunEnvironment | null
}

export type RunSession = {
  id: Id
  ticketId: Id
  workspacePath: string | null
  /** The agent had asked its owner something and nobody has settled that wait. */
  waiting?: true
}

/** 'cannot-tell' is never treated as dead. */
export type SessionState = 'live' | 'dead' | 'cannot-tell'

export type SessionInspection = {
  /** 'none' when the session never had a workspace on disk. */
  workspace: 'present' | 'missing' | 'unknown' | 'none'
  /** Null when the runner cannot say. */
  lastProgressAt: Timestamp | null
}

/**
 * `message` is the last thing the agent said, when the runner knows it. `cost` is in USD and holds
 * only what is known; `usage` says what is not, and is missing from runners that do not report it.
 * `commit` is what git had checked out when the agent ended; only for steps with a verdict.
 * `delivered` is the ticket branch's head once the engine had merged its base in and pushed it.
 */
export type RunOutcome = (
  | {
      kind: 'done'
      cost: number
      summary: string
      commit?: string | null
      delivered?: string | null
    }
  /** `question` is what the agent asks its owner; without one, `reason` says what blocked it. */
  | {
      kind: 'blocked'
      cost: number
      reason: string
      question?: string
      message?: string
      /** What the command that blocked it printed, uncleaned. */
      errorOutput?: string
      /**
       * Set while the agent is still there and goes on once a person answers: this is no result.
       * Epoch ms it began to ask, the same after a restart.
       */
      askedAt?: number
    }
  | { kind: 'crash'; cost: number; reason: string; message?: string }
  /** The runner's account is out of subscription usage. Null reset when it did not say. */
  | {
      kind: 'usage-limit'
      cost: number
      reason: string
      resetsAt: Timestamp | null
      /** IANA zone the reset was stated in (else the runner host's), for showing it as written. */
      resetZone?: string
      message?: string
    }
  | { kind: 'unknown'; cost: number; reason: string; message?: string }
) & { usage?: SessionUsage }

/** The agent waits for a person and goes on once it is answered. */
export const isAsking = (outcome: RunOutcome): boolean =>
  outcome.kind === 'blocked' && outcome.askedAt !== undefined

/** 'waiting' also when the runner cannot tell; 'gone' only on proof. */
export type AnswerState = 'waiting' | 'moved-on' | 'gone'

export type RunnerHost = {
  start: (request: RunRequest) => Promise<RunSession>
  /** Takes back the agent an earlier engine run started for this request, or null. */
  adopt?: (request: RunRequest) => Promise<RunSession | null>
  /** Stays pending while the run hangs. */
  outcome: (session: RunSession) => Promise<RunOutcome>
  /** One look at an agent whose outcome has `askedAt`. After 'moved-on', ask for its outcome again. */
  answer?: (session: RunSession) => Promise<AnswerState>
  /** Makes an unanswered question the session's result, without touching the agent. */
  endWait?: (session: RunSession) => Promise<RunOutcome | null>
  state: (session: RunSession) => Promise<SessionState>
  inspect?: (session: RunSession) => Promise<SessionInspection>
  /** What a session used so far, for one whose run ended without an outcome. Never throws. */
  usage?: (session: RunSession) => Promise<RunUsage | null>
  /** The last lines the agent's terminal printed, or null when they cannot be read. */
  tail?: (session: RunSession) => Promise<string | null>
  /** Sessions this host still knows about, for recovery after a restart. */
  sessions: () => Promise<RunSession[]>
  /** Stops the agent and whatever it left running. */
  stop: (session: RunSession) => Promise<void>
  /** Stops processes the run left behind in its workspace, never the agent's terminal; never throws. */
  stopLeftovers?: (session: RunSession) => Promise<void>
  /** Keeps uncommitted and unpushed work and says why; never deletes a folder workspace. */
  cleanup: (session: RunSession) => Promise<string | null>
}
