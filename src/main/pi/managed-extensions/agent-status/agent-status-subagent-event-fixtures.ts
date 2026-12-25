import type { AgentStatusExtensionHarness } from './agent-status-extension-test-harness'

// Event shapes and orderings mirror traces recorded from pi-subagents 0.71.0.
const WORKFLOW = 'workflow-1'
export const idle = { isIdle: () => true }

type PostedChild = { id: string; state: string; startedAt: number; agentType?: string }
type PostedPayload = {
  hook_event_name: string
  session_id?: string
  session_file?: string
  subagents?: PostedChild[]
}

export function posts(harness: AgentStatusExtensionHarness): PostedPayload[] {
  return harness.fetchMock.mock.calls.map((call) => {
    const body: { payload: PostedPayload } = JSON.parse(String(call[1]?.body))
    return body.payload
  })
}

export function startChild(
  harness: AgentStatusExtensionHarness,
  id: string,
  parent = WORKFLOW
): void {
  harness.emitPiEvent('subagent:async-started', {
    id,
    mode: 'single',
    pid: 4000,
    parentWorkflowRunId: parent
  })
}

export function complete(harness: AgentStatusExtensionHarness, id: string): void {
  harness.emitPiEvent('subagent:async-complete', { id, runId: id, state: 'complete' })
}
