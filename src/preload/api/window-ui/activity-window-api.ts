import type { ActivityAgentTarget } from '#shared/agent-status/presentation/activity-agent-target'

export type ActivityWindowApi = {
  open: () => Promise<void>
  /** From the Activity window: raises the window that draws this agent and opens it there. */
  openAgent: (target: ActivityAgentTarget) => Promise<boolean>
  onAgentOpened: (callback: (target: ActivityAgentTarget) => void) => () => void
}
