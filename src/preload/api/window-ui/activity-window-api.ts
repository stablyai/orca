import type { ActivityAgentTarget } from '#shared/agent-status/presentation/activity-agent-target'

export type ActivityWindowApi = {
  open: () => Promise<void>
  /** From the Activity window: raises the window that draws this agent and opens it there. */
  openAgent: (target: ActivityAgentTarget) => Promise<boolean>
  /** A window that drew workspaces is gone, so its agents are no longer its to list. */
  onWindowClosed: (callback: (windowKey: string) => void) => () => void
  onAgentOpened: (callback: (target: ActivityAgentTarget) => void) => () => void
  /** In a workspace window: the Activity window closed or crashed, so nothing reads what it sends. */
  onActivityGone: (callback: () => void) => () => void
}
