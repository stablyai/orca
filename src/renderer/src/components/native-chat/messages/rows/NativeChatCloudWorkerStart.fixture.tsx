import { projectStructuredAgentStartItem } from '../../../../../../shared/native-chat/transcript/messages/structured-agent-start-projection'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import { NativeChatWorkersContext } from '../../native-chat-workers-context'
import { MessageRow } from './NativeChatMessageRow'

const RUNNING: readonly OrchestrationSessionWorker[] = [
  {
    dispatchId: 'cloud-dispatch',
    taskId: 'cloud-task',
    runId: 'cloud-run',
    title: 'Run the full test suite',
    agent: 'claude-cloud',
    state: 'working',
    activity: 'working',
    liveness: 'live',
    host: 'local',
    worktreeId: null,
    paneKey: null,
    chatSessionId: null,
    startedAt: 0,
    settledAt: null
  }
]

const cloudStarted = projectStructuredAgentStartItem({
  itemId: 'cloud-started',
  revision: 1,
  sequence: 9,
  observedAt: 1_800_000_000_000,
  body: {
    kind: 'agent-start',
    dispatchId: 'cloud-dispatch',
    task: 'Run the full test suite on the pushed commit and list each failure with its cause.',
    cloud: { why: 'The full suite takes about 25 minutes here.' },
    worker: {
      party: { address: 'dispatch:cloud-dispatch', terminalHandle: null, orcaSessionId: null },
      name: 'Run the full test suite',
      agent: 'claude-cloud'
    }
  }
})!
export const cloudStart = defineFixture({
  width: 560,
  render: () => (
    <NativeChatWorkersContext.Provider value={RUNNING}>
      <div className="space-y-1 bg-chat-pane p-4">
        {[cloudStarted, { ...cloudStarted, id: 'cloud-open' }].map((message) => (
          <MessageRow
            key={message.id}
            message={message}
            expandSignal={false}
            onScrollMessageToTop={() => {}}
            runtimeContext={{
              worktreeId: 'fixture',
              worktreePath: null,
              target: { kind: 'local' }
            }}
          />
        ))}
      </div>
    </NativeChatWorkersContext.Provider>
  ),
  interact: (frame) => {
    const rows = frame.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')
    Array.from(rows).at(-1)?.click()
    // Stop shows on hover or keyboard focus.
    frame
      .querySelector<HTMLButtonElement>('button[aria-label^="Stop"]')
      ?.focus({ focusVisible: true })
  }
})
