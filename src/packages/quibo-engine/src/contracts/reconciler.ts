import type { Actor, Id } from './records'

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

export type PullRequestLookup = {
  /**
   * Those of the ticket behind `branch`, whichever `quibo/ticket-<n>-*` branch they come from.
   * Null when GitHub cannot be asked, which is never read as "no pull request".
   */
  find: (repo: string, branch: string) => Promise<PullRequest[] | null>
}

/** A scripted comparison of engine state with reality. It never runs a model or an agent. */
export type Reconciler = {
  run: (actor: Actor) => Promise<Finding[]>
}
