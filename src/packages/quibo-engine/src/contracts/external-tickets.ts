import type { Actor, Id, ReviewDecision, TicketFacts } from './records'

/** Where the work is, in the words of whoever does it. 'unknown' is said, never guessed. */
export const EXTERNAL_PHASES = [
  'queued',
  'spec',
  'implementation',
  'verification',
  'review',
  'merge',
  'deploy',
  'done',
  'unknown'
] as const
export type ExternalPhase = (typeof EXTERNAL_PHASES)[number]

/** `outside` is anyone the source does not name; `finished` needs nobody any more. */
export const EXTERNAL_HOLDERS = ['herdr', 'outside', 'finished'] as const
export type ExternalHolder = (typeof EXTERNAL_HOLDERS)[number]

/** Null is unknown. */
export type ExternalPullRequest = {
  repo: string
  number: number
  url: string | null
  state: TicketFacts['prState']
  ci: TicketFacts['ciState']
  review: ReviewDecision | null
}

/** What another tool says of a ticket it keeps too. */
export type ExternalTicket = {
  phase: ExternalPhase
  /** The status in the source's own words. */
  status: string | null
  url: string | null
  pullRequests: ExternalPullRequest[]
  /** When it was made in the source; the engine's own time is only when the sync found it. */
  createdAt: string | null
}

/** One ticket as the sync found it. At least one of `id` and `key` is set. */
export type MirroredTicket = ExternalTicket & {
  id: string | null
  /** The short name people use, such as ET-1234. */
  key: string | null
  /** Null for a ticket Quibo may work on, once someone presses Launch. */
  heldBy: ExternalHolder | null
  title: string
  body: string
  projectId: Id
  priority: number
  /** Left out when the engine has no such workflow. */
  workflowName: string | null
}

export type MirrorOutcome = {
  id: string | null
  key: string | null
  /** 'kept' is a ticket Quibo works on: only what the source says about it may change. */
  action: 'created' | 'updated' | 'unchanged' | 'kept' | 'conflict'
  /** Null when it does not exist yet, or two tickets claim to be it. */
  number: number | null
  note: string | null
}

export type MirrorTickets = (
  actor: Actor,
  input: { tickets: MirroredTicket[]; dryRun: boolean }
) => Promise<MirrorOutcome[]>
