import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'

export type LaunchResumeIdentityEvent = {
  paneKey: string
  worktreeId?: string
  agentType: string
  providerSession: AgentProviderSessionMetadata
  /** Only corrects a live row that still names this path. */
  movedFrom?: string
  /** When the pane's process launched; a row reported since then is the agent's own. */
  launchedAt: number
}
