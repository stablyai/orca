export type DispatchBriefRowFields = {
  /** First UTC timestamp when `orchestration brief` stamped receipt for this Dispatch. */
  brief_fetched_at: string | null
  /** Optional JSON context (extraSpec, baseDrift, gateContext) preserved for `orchestration brief`. */
  brief_context: string | null
}

export type DispatchBriefContext = {
  /** The reopened worker received only a pointer. Its first fetch delivers the task. */
  briefOnResume?: true
  extraSpec?: string
  /** Preserves stripped task spec when coordinator dispatch removed directives such as allow-stale-base. */
  taskSpecOverride?: string
  baseDrift?: {
    base: string
    behind: number
    recentSubjects: string[]
  }
  gateContext?: string
  /** Preserves explicit coordinator handle for system-created dispatches whose row has no creator_handle. */
  coordinatorHandle?: string
  /** Preserves live-observed Antigravity status for existing-terminal briefs when cached PTY fields are empty. */
  runsInAntigravity?: boolean
}
