import type { ActivityAgentTarget } from '#shared/window-ownership/activity-agent-target'

export type ActivityWindowApi = {
  open: () => Promise<void>
  openAgent: (target: ActivityAgentTarget) => Promise<boolean>
  onAgentOpened: (callback: (target: ActivityAgentTarget) => void) => () => void
  consumePendingAgentOpen: () => Promise<ActivityAgentTarget | null>
}
