import type { ExternalHolder, ExternalTicket } from './external-tickets'

/** Random id; tickets also carry a short number for people. */
export type Id = string
/** ISO-8601 UTC, so records survive the wire unchanged. */
export type Timestamp = string

export const ROLES = ['owner', 'admin', 'member', 'viewer', 'cloud-runner'] as const
export type Role = (typeof ROLES)[number]

export type Member = { id: Id; name: string; role: Role }

/** Who is acting. Only kind 'person' may approve. */
export type Actor = {
  kind: 'person' | 'agent' | 'machine' | 'engine' | 'doctor'
  memberId: Id | null
  machineId: Id | null
  role: Role
}

export type Project = { id: Id; name: string; repo: string | null; folder: string | null }

export type TicketStatus =
  | 'open'
  | 'waiting'
  | 'needs-approval'
  | 'needs-owner'
  | 'running'
  | 'stopping'
  | 'done'
  | 'cancelled'

/** The agents an organisation keeps running, which an internal ticket can be for. */
export const STANDING_AGENTS = ['lead', 'architect', 'security'] as const
export type StandingAgent = (typeof STANDING_AGENTS)[number]

export type Ticket = {
  id: Id
  number: number
  projectId: Id
  title: string
  body: string
  status: TicketStatus
  priority: number
  version: number
  workflowName: string | null
  /** Why it is not running, shown to people. */
  reason: string | null
  createdAt: Timestamp
  updatedAt: Timestamp
  /** No agent starts on it until someone presses Launch. Older engines leave it out. */
  awaitingLaunch?: boolean
  /** The organisation's own work, never sent to Notion. Older engines leave it out. */
  internal?: boolean
  /** Only on internal tickets. A note of who it is for: it starts nothing. */
  assignedTo?: StandingAgent | null
  /** The same on every ticket linked to this one, such as one per app for a change that spans them. */
  groupId?: Id | null
  /** Who works on it outside Quibo; then nothing here may start or change it. Older engines leave these out. */
  heldBy?: ExternalHolder | null
  /** Its id and short name in the tool that keeps it too, and what that tool last said. */
  externalId?: string | null
  externalKey?: string | null
  external?: ExternalTicket | null
  /** Only on listed tickets; null when nothing was recorded. */
  facts?: TicketFacts | null
  /** Only on listed tickets; null while no pull request is known. Older engines leave it out. */
  pullRequest?: ListedPullRequest | null
  /** Only on listed tickets: the newest claim, held or not. Null when no machine ever took it. */
  lastRun?: { machineId: Id; claimedAt: Timestamp } | null
  /** Only on listed tickets whose current step is stored. Older engines leave it out. */
  place?: TicketPlace
}

/** The step a ticket is at, by its index in the steps of its workflow. */
export type TicketPlace = {
  index: number
  steps: { name: string; kind?: string; verdict?: true }[]
}

/** What reviewers decided: 'pending' is a required review nobody gave, 'none' that nothing was decided. */
export type ReviewDecision = 'approved' | 'changes' | 'pending' | 'none'

/** Null is unknown. */
export type ListedPullRequest = {
  review: ReviewDecision | null
  /** How many checks its last commit has, skipped ones included. */
  checks: number | null
}

/** Where a ticket came from and what GitHub last said about its pull request. Null is unknown. */
export type TicketFacts = {
  sourceUrl: string | null
  branch: string | null
  prNumber: number | null
  prUrl: string | null
  prState: 'open' | 'draft' | 'merged' | 'closed' | null
  ciState: 'passing' | 'failing' | 'pending' | null
  ciUrl: string | null
  /** Where the last commit of the open pull request is deployed. */
  previewUrl: string | null
  /** Whether the first CI run that finished on the pull request passed. */
  ciFirstPassed: boolean | null
  /** Versions of the pull request that someone other than its author reviewed. */
  reviewRounds: number | null
  mergedAt: Timestamp | null
  /** The merged pull request GitHub's Revert button made; null does not mean it was kept. */
  revertedBy: number | null
  /** When GitHub last answered; then a null `prNumber` means there is no pull request. */
  checkedAt: Timestamp | null
}

/** Append-only. `sequence` is the engine-wide order used by the change stream. */
export type TicketEvent = {
  id: Id
  sequence: number
  ticketId: Id | null
  author: Actor
  type: string
  data: Record<string, unknown>
  createdAt: Timestamp
}

export type Message = {
  id: Id
  ticketId: Id
  authorId: Id | null
  body: string
  createdAt: Timestamp
}

export type Claim = {
  ticketId: Id
  machineId: Id
  leaseId: Id
  claimNumber: number
  expiresAt: Timestamp
}

export type Machine = {
  id: Id
  ownerId: Id
  name: string
  kind: 'computer' | 'cloud'
  runAgents: boolean
  /** The heartbeat of a computer that runs agents. */
  lastSeenAt: Timestamp | null
  /** When its app last followed an engine; agents or not. */
  lastConnectedAt?: Timestamp | null
  version: string | null
  secretNames: string[]
  /** Set when the machine stops claiming: low RAM or disk, or a subscription limit. */
  blockedReason: string | null
  /** The dispatcher's cap on agents working at once; null until its engine reports one. */
  maxConcurrent: number | null
  /** Its app follows this engine's events now. Only the API knows; says nothing about running agents. */
  connected?: boolean
}

export type RunnerRule =
  | { kind: 'local-only' }
  | { kind: 'cloud-only' }
  | { kind: 'any' }
  | { kind: 'machine'; machineId: Id }

export const STEP_KINDS = ['agent', 'person', 'check'] as const
export type StepKind = (typeof STEP_KINDS)[number]

/** A bot that has to review every last commit before a check step passes. */
export type Reviewer = {
  /** Its GitHub name, with or without `[bot]`. */
  login: string
  /** The comment that makes it review. */
  ask: string
  /** How long it may take before it is asked, and again before the owner is. */
  waitMinutes?: number
}

export type WorkflowStep = {
  name: string
  needsApproval: boolean
  /**
   * 'person' waits for the owner and 'check' for GitHub's CI and reviews; neither ever starts an
   * agent. Without a kind it is an agent's.
   */
  kind?: StepKind
  role?: string
  /** The role pack's prompt, copied here so any machine can run the step. */
  instructions?: string
  /** The earlier step to go back to when this one is rejected, reports FAIL or fails its check. */
  returnsTo?: string
  /** The agent has to end with one PASS or FAIL line. */
  verdict?: true
  /** On a person step: only GitHub saying the pull request is merged passes it, no approval. */
  passesOn?: 'merge'
  /** The step is skipped when the ticket got past its merge step without a merge. */
  requires?: 'merge'
  /** On a check step. */
  reviewer?: Reviewer
}

export type Workflow = {
  name: string
  steps: WorkflowStep[]
  runner: RunnerRule
  requiredSecrets: string[]
  /** No ticket may be given or start it. Omitted on save keeps the stored value. */
  disabled?: boolean
}

export type BudgetScope = { kind: 'ticket' | 'machine' | 'project' | 'global'; id: Id | null }

export type Budget = { scope: BudgetScope; tiers: number[]; limit: number; spent: number }

export type Spend = { ticketId: Id; machineId: Id; amount: number; at: Timestamp }
