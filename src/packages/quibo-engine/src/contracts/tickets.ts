import type { Queryable } from './platform'
import type {
  Actor,
  Id,
  Member,
  Message,
  Project,
  Role,
  Ticket,
  TicketEvent,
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

export type TicketChanges = Partial<
  Pick<Ticket, 'title' | 'body' | 'status' | 'priority' | 'workflowName' | 'reason' | 'projectId'>
>

export type TicketFilter = { projectId?: Id; status?: Ticket['status'] }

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
  create: (actor: Actor, ticket: NewTicket) => Promise<Ticket>
  update: (
    actor: Actor,
    ticketId: Id,
    expectedVersion: number,
    changes: TicketChanges
  ) => Promise<Ticket>
  /** Passing the same `id` again adds nothing. */
  comment: (actor: Actor, ticketId: Id, body: string, id?: Id) => Promise<Message>
  comments: (actor: Actor, ticketId: Id) => Promise<Message[]>
  history: (actor: Actor, ticketId: Id) => Promise<TicketEvent[]>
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
