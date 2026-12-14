import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type { AgentSessionThreadGoalChange } from '../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'

export type AcpThreadGoalControl = {
  supported(initialized: InitializeResponse): boolean
  requests(
    change: AgentSessionThreadGoalChange,
    replacesGoal: boolean
  ): {
    method: string
    params: Record<string, unknown>
  }[]
}
