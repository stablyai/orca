// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { workerMailFixture } from '../../../../../../shared/agent-session/orchestration-mail.test-fixture'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import { NativeChatWorkersContext } from '../../native-chat-workers-context'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'

afterEach(cleanup)

const workers: OrchestrationSessionWorker[] = [
  {
    dispatchId: 'review-dispatch',
    taskId: 'review-task',
    runId: 'run_review',
    title: 'Review worker',
    agent: 'codex',
    state: 'failed',
    liveness: 'exited',
    host: 'local',
    worktreeId: null,
    paneKey: null,
    chatSessionId: null,
    startedAt: 1000,
    settledAt: 5000
  }
]

it('marks a failed worker on its start and its report, not on a message it sent before failing', () => {
  const mail = workerMailFixture(1)
  const rows = {
    start: { ...mail, timestamp: 1000, agentStartDispatchId: 'review-dispatch' },
    earlier: { ...mail, timestamp: 4999 },
    report: { ...mail, timestamp: 5000 }
  }
  render(
    <TooltipProvider>
      <NativeChatWorkersContext.Provider value={workers}>
        {Object.entries(rows).map(([id, message]) => (
          <div key={id} data-testid={id}>
            <NativeChatAgentMessageCard
              message={message}
              from={message.from}
              onRefolded={() => {}}
            />
          </div>
        ))}
      </NativeChatWorkersContext.Provider>
    </TooltipProvider>
  )
  const marked = (id: string): boolean =>
    screen.getByTestId(id).querySelector('[data-event-badge="failed"]') !== null
  expect([marked('start'), marked('earlier'), marked('report')]).toEqual([true, false, true])
})
