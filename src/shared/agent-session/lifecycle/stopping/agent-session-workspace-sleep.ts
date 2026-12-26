// Strict sleepWorkspace params accept markAsleep only when advertised; older hosts stop chats without marking the workspace asleep.
export const AGENT_SESSION_WORKSPACE_SLEEP_MARK_RUNTIME_CAPABILITY =
  'agent-session.workspace-sleep-mark.v1' as const

/** Why a project move could not take a chat's agent as gone. */
export const AGENT_SESSION_MOVE_PAUSE_REFUSALS = [
  /** Its agent runs here, or its recorded process still does. */
  'chat_running',
  /** Something may still hold it, and nothing here can say. */
  'chat_unverifiable',
  'chat_unreadable',
  /** This app run gave its claim up without proof; the next run may take it. */
  'chat_released_this_run'
] as const

export type AgentSessionMovePauseRefusal = (typeof AGENT_SESSION_MOVE_PAUSE_REFUSALS)[number]

export type AgentSessionWorkspaceSleepResult = {
  stoppedSessionIds: string[]
  /** For a project move: the stopped ones whose agent nothing proved gone. */
  unprovenSessionIds?: string[]
  failures?: {
    sessionId?: string
    reason: 'inventory-unavailable' | 'stop-unverifiable'
    /** For a project move only. */
    moveRefusal?: AgentSessionMovePauseRefusal
  }[]
}
