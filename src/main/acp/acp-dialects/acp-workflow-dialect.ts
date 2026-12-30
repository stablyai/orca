import type { AgentChildWorkWorkflow } from '#shared/agent-status/child-work/agent-status-child-work-workflow'

/** One workflow run and the agents it has started so far. */
export type AcpWorkflowUpdate = {
  id: string
  name: string
  state: 'working' | 'completed' | 'failed' | 'stopped'
  workflow: AgentChildWorkWorkflow
}
