// The ticket drawer's panel and worker contract.

export type TicketPr = { label: string; href: string | null; status: string }

export type TicketEvent = {
  id: number
  /** Milliseconds since the epoch; 0 when the row carries no readable time. */
  at: number
  kind: string
  cmd: string
  by: string
  text: string
}

/** One agent claim: starts when claimed and ends when released; null end means still running. */
export type TicketRun = {
  claimNumber: number | null
  machine: string
  startedAt: number
  endedAt: number | null
}

/** The run whose result sync refused because another machine had claimed the ticket since. */
export type TicketSyncConflict = {
  /** The claim that outran the refused run; null when no conflict event names it. */
  claimNumber: number | null
  /** What the ticket kept, and what the outrun machine wanted. */
  kept: string
  rejected: string
  at: number
}

/** The engine's top-level ci/review/merged, else what the PR entries' own states say. */
export type TicketPipeline = {
  ci: 'passing' | 'failing' | 'pending' | null
  review: 'approved' | 'changes' | 'pending' | null
  merged: boolean
}

export type TicketDetail = {
  id: string
  title: string
  phase: string
  workflow: string
  worker: string
  /** Why the engine is holding the ticket; empty when it says nothing. */
  reason: string
  spec: string
  prs: TicketPr[]
  /** Absent from workers older than this panel. */
  pipeline?: TicketPipeline
  runs: TicketRun[]
  /** The Herdr runner's branch, `quibo/ticket-<N>-<id8>`; empty when no run recorded one. */
  branch: string
  events: TicketEvent[]
  /** True when older events were left out. */
  truncated: boolean
  /** Null unless the ticket waits for a person to settle a sync conflict. */
  conflict: TicketSyncConflict | null
}

export type TicketDetailResult = {
  ticket: TicketDetail | null
  error: string | null
  sample?: boolean
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    ticket: { input: { id: string }; output: TicketDetailResult }
  }
}
