import type { EvaluationRun, TicketEvaluation } from './evaluations'
import type { MirrorTickets } from './external-tickets'
import type { Queryable } from './platform'
import type {
  Actor,
  Id,
  Member,
  Message,
  Project,
  Role,
  StandingAgent,
  Ticket,
  TicketEvent,
  TicketFacts,
  Timestamp
} from './records'

export type NewEvent = Pick<TicketEvent, 'ticketId' | 'author' | 'type' | 'data'>

export type EventStore = {
  /** Pass the transaction of the change so both commit together. */
  append: (tx: Queryable, event: NewEvent) => Promise<TicketEvent>
  since: (sequence: number, limit?: number) => Promise<TicketEvent[]>
  subscribe: (listener: (event: TicketEvent) => void) => () => void
}

export type NewTicket = Pick<Ticket, 'projectId' | 'title'> &
  Partial<Pick<Ticket, 'body' | 'priority' | 'workflowName'>> & {
    /** https link to the card or issue it came from. */
    sourceUrl?: string
  }

/** Has no source: a link to a card would tie it to Notion. */
export type NewInternalTicket = Omit<NewTicket, 'sourceUrl'> & { assignedTo: StandingAgent }

export type TicketChanges = Partial<
  Pick<Ticket, 'title' | 'body' | 'status' | 'priority' | 'workflowName' | 'reason' | 'projectId'>
>

export type TicketFilter = { projectId?: Id; status?: Ticket['status'] }

/** Compared with when the ticket was last set to done. */
export type OutcomeQuery = { from?: Timestamp }

/** A finished ticket's facts and sessions. Null is unknown, never "no" or 0. */
export type TicketOutcome = {
  ticketId: Id
  closedAt: Timestamp
  /** When a machine first claimed it. */
  startedAt: Timestamp | null
  facts: TicketFacts | null
  /** Empty when no session was recorded. A null model is one nobody could read. */
  agents: string[]
  models: (string | null)[]
  sessions: number
  /** Sessions `costUsd` leaves out, in whole or in part. */
  unknownSessions: number
  costUsd: number | null
  /** The newest result, also while a new evaluation runs or after one failed. */
  evaluation: TicketEvaluation | null
  evaluationRun: EvaluationRun | null
}

/** A ticket whose runs failed more than once. */
export type RepeatedFailure = {
  ticketId: Id
  failures: number
  lastFailedAt: Timestamp
  /** Null when no session of that run was recorded. */
  lastStep: string | null
  /** One short line without secrets, never a log. */
  lastError: string | null
}

export type TicketService = {
  list: (actor: Actor, filter?: TicketFilter) => Promise<Ticket[]>
  get: (actor: Actor, ticketId: Id) => Promise<Ticket>
  /** Never starts it: it waits for Launch unless the organisation's Auto-start is on. */
  create: (actor: Actor, ticket: NewTicket) => Promise<Ticket>
  /** Apart from `create`, so an engine that does not know internal tickets refuses it. */
  createInternal: (actor: Actor, ticket: NewInternalTicket) => Promise<Ticket>
  update: (
    actor: Actor,
    ticketId: Id,
    expectedVersion: number,
    changes: TicketChanges
  ) => Promise<Ticket>
  /** Puts the ticket in the other one's group; null takes it out of its group. */
  link: (actor: Actor, ticketId: Id, toTicketId: Id | null) => Promise<Ticket>
  /** Passing the same `id` again adds nothing. */
  comment: (actor: Actor, ticketId: Id, body: string, id?: Id) => Promise<Message>
  comments: (actor: Actor, ticketId: Id) => Promise<Message[]>
  history: (actor: Actor, ticketId: Id) => Promise<TicketEvent[]>
  /** Done tickets only: a cancelled one has no result to score. */
  outcomes: (actor: Actor, query?: OutcomeQuery) => Promise<TicketOutcome[]>
  /** Brings in tickets another tool keeps. Doing it again changes only what that tool changed. */
  mirror: MirrorTickets
  repeatedFailures: (actor: Actor, query: { from: Timestamp }) => Promise<RepeatedFailure[]>
}

export type MemberLogin = { login: string; password: string }

export type MemberService = {
  list: (actor: Actor) => Promise<Member[]>
  add: (actor: Actor, name: string, role: Role) => Promise<Member>
  setRole: (actor: Actor, memberId: Id, role: Role) => Promise<Member>
  remove: (actor: Actor, memberId: Id) => Promise<void>
  /**
   * A new database login for one person; refused if they have one, unless reset replaces it.
   * With inviteHours the password is a single-use code that grants nothing until redeemed.
   */
  createLogin: (
    actor: Actor,
    memberId: Id,
    options?: { reset?: boolean; inviteHours?: number }
  ) => Promise<MemberLogin>
  projects: (actor: Actor) => Promise<Project[]>
  addProject: (actor: Actor, project: Omit<Project, 'id'>) => Promise<Project>
}
