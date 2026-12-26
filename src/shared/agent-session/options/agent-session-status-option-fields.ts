import type { AgentSessionInteractionMode } from './permissions/agent-session-interaction-mode'

/** The saved and running options a chat's host status publishes. */
export type AgentSessionStatusOptionFields = {
  /** The chat's saved effort, Fast and speed picks, encoded; another device's pick moves them so a
   *  client re-reads options. Absent from older hosts. */
  effort?: string
  fastMode?: string
  serviceTier?: string
  /** Saved next-turn intent; moves clients' option stamps without a turn or model change. */
  interactionMode?: AgentSessionInteractionMode
  /** That intent when it is a mode the agent lists itself. Absent from older hosts. */
  agentInteractionMode?: string
  /** The mode the current child's agent reports running; moving it makes clients re-read options.
   *  Absent from older hosts. */
  reportedInteractionMode?: string
}
