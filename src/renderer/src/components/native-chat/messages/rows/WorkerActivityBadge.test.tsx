// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { WorkerActivityRow } from '@/components/bots/WorkerActivityRow'
import { TooltipProvider } from '@/components/ui/tooltip'
import { workerMailFixture } from '../../../../../../shared/agent-session/orchestration-mail.test-fixture'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import { NativeChatWorkersContext } from '../../native-chat-workers-context'
import { WorkerDockRow, type WorkerDockRowView } from '../../tools/tasks/dock/WorkerDockRow'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'

afterEach(cleanup)

it('shares the live badge and spoken state across the dock, Workers tray and both mail rows', () => {
  const single = workerMailFixture(1)
  const folded = workerMailFixture(2)
  const worker: OrchestrationSessionWorker = {
    dispatchId: 'review-dispatch',
    taskId: 'review-task',
    runId: 'run_review',
    title: 'Tray worker',
    agent: 'codex',
    state: 'working',
    liveness: 'live',
    host: 'local',
    worktreeId: null,
    paneKey: null,
    chatSessionId: null,
    startedAt: 0,
    settledAt: null
  }
  const dockRow: WorkerDockRowView = {
    id: worker.dispatchId,
    dispatchId: worker.dispatchId,
    source: 'reviewer',
    kind: 'worker',
    name: 'Dock worker',
    title: 'Dock worker',
    model: null,
    state: 'running',
    changedAt: null,
    startedAt: null,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: false,
    ownerActionsAvailable: true
  }
  type DockState = 'running' | 'idle' | 'coordinator'
  const workersInState = (state: DockState): [OrchestrationSessionWorker] => [
    {
      ...worker,
      activity: state === 'running' ? 'working' : 'done',
      pendingQuestion: state === 'coordinator'
    }
  ]
  const tree = (state: DockState, workers: [OrchestrationSessionWorker]) => {
    const [live] = workers
    return (
      <TooltipProvider>
        <WorkerDockRow
          row={{ ...dockRow, state }}
          mixed={false}
          visible
          pending={false}
          onOpen={() => {}}
          onAction={() => {}}
        />
        <WorkerActivityRow
          dispatchId={live.dispatchId}
          title={live.title}
          dot={null}
          running
          worker={live}
          coordinator="Review coordinator"
          workspaceId={null}
          target={{ kind: 'local' }}
          canStop={false}
          onOpen={() => {}}
        />
        <NativeChatWorkersContext.Provider value={workers}>
          {(
            [
              ['single', single],
              ['folded', folded]
            ] as const
          ).map(([id, message]) => (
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
  }
  const { rerender } = render(tree('running', workersInState('running')))
  for (const [state, badge, spoken] of [
    ['running', 'working', 'Working'],
    ['idle', 'idle', 'Idle'],
    ['coordinator', 'coordinator', 'Waiting on coordinator']
  ] as const) {
    rerender(tree(state, workersInState(state)))
    for (const name of ['Dock worker', 'Tray worker']) {
      const row = screen.getByRole('button', { name: new RegExp(`${name}.*${spoken}`) })
      expect(row.querySelector(`[data-event-badge="${badge}"]`)).not.toBeNull()
    }
    const singleCard = screen.getByTestId('single')
    const foldedCard = screen.getByTestId('folded')
    expect(
      within(singleCard).getByRole('button', { name: new RegExp(`Review worker.*${spoken}`) })
    ).toBeDefined()
    expect(
      within(foldedCard).getByRole('button', {
        name: new RegExp(`Review worker.*${spoken}.*2 messages`)
      })
    ).toBeDefined()
    for (const card of [singleCard, foldedCard]) {
      expect(card.querySelector(`[data-event-badge="${badge}"]`)).not.toBeNull()
    }
  }
  rerender(tree('running', [{ ...worker, activity: 'unknown' }]))
  expect(
    screen.getByRole('button', { name: 'Tray worker' }).querySelector('[data-event-badge]')
  ).toBeNull()
  expect(screen.getByTestId('single').querySelector('[data-event-badge]')).toBeNull()
  expect(screen.getByTestId('folded').querySelector('[data-event-badge]')).toBeNull()
})
