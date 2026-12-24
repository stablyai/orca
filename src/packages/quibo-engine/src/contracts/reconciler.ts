import type { Actor, Id, ReviewDecision, TicketFacts } from './records'

export type FindingKind =
  | 'pr-merged'
  | 'pr-closed'
  | 'worktree-missing'
  | 'worktree-kept'
  | 'agent-stuck'
  | 'lease-offline'

export type Finding = {
  ticketId: Id
  kind: FindingKind
  /** 'fixed' was applied automatically; 'unclear' went to "Needs Omar". */
  action: 'fixed' | 'unclear'
  /** Identifies one occurrence, so it is acted on once. */
  key: string
  detail: string
  sessionId: Id | null
}

/** Hook for the read-only doctor agent (Q-164). It is told once per case and cannot fail a pass. */
export type UnclearCaseHook = {
  onUnclearCase: (finding: Finding) => void | Promise<void>
}

export type PullRequest = {
  number: number
  state: 'open' | 'merged' | 'closed'
  /** When GitHub says it was closed or merged; null when open or unknown. */
  closedAt?: string | null
  /** The pull request a "Superseded by #N" comment on it names. */
  supersededBy?: number | null
}

/** The state of a pull request's last commit. Everything written by others in it is untrusted. */
export type PullRequestReview = {
  /** How many checks it has, skipped ones included. */
  checks: number
  /** Whether one of them has not finished. */
  running: boolean
  failed: string[]
  /** GitHub starts no checks on a pull request that conflicts with its base. */
  conflicting: boolean
  /** Reviewers whose latest approval or refusal asks for changes. */
  changes: { id: string; author: string; body: string }[]
  /** Missing from what an older engine stored. */
  decision?: ReviewDecision
  /** Unresolved ones; null when GitHub did not say. */
  threads: {
    open: number
    first: { id?: string; bot?: boolean; author: string; path: string; body: string }[]
  } | null
  /** Who reviewed the last commit. */
  reviewed?: string[]
}

export type PullRequestFacts = Omit<
  TicketFacts,
  'sourceUrl' | 'previewUrl' | 'revertedBy' | 'checkedAt'
> & {
  /** Left out when GitHub did not say, so the last answer stays. */
  previewUrl?: string | null
  /** The last commit. */
  head?: string | null
  review?: PullRequestReview | null
}

export type ChangedFile = {
  path: string
  /** GitHub's word for it, such as `modified` or `renamed`. */
  status: string
  additions: number
  deletions: number
  /** Null for a binary file, or a diff GitHub finds too large to send. */
  patch: string | null
}

/** What a merged pull request changed. */
export type MergedChange = {
  /** The commit it became on the base branch. */
  commitSha: string
  files: ChangedFile[]
  /** False when it changes more files than were read. */
  complete: boolean
}

export type PullRequestLookup = {
  /**
   * Those of the ticket behind `branch`, whichever `quibo/ticket-<n>-*` branch they come from.
   * Null when GitHub cannot be asked, which is never read as "no pull request".
   */
  find: (repo: string, branch: string) => Promise<PullRequest[] | null>
  /** `ciFirstPassed` is what an earlier read found: it never changes. Null as in `find`. */
  facts?: (
    repo: string,
    number: number,
    ciFirstPassed: boolean | null
  ) => Promise<PullRequestFacts | null>
  /** Merged pull requests that revert another, by the number they revert. Null as in `find`. */
  reverts?: (repo: string) => Promise<Map<number, number> | null>
  /** `not-merged` when GitHub says so. Null as in `find`. */
  mergedChange?: (repo: string, number: number) => Promise<MergedChange | 'not-merged' | null>
}

/** A scripted comparison of engine state with reality. It never runs a model or an agent. */
export type Reconciler = {
  run: (actor: Actor) => Promise<Finding[]>
}
