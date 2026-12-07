// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkerActivityRow } from '@/components/bots/WorkerActivityRow'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { OrchestrationSessionWorker } from '../../../../shared/orchestration-session-workers'

const NOW = Date.parse('2026-12-05T18:00:00.000Z')

beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const worker: OrchestrationSessionWorker = {
  dispatchId: 'asleep-dispatch',
  taskId: 'asleep-task',
  runId: 'run_asleep',
  title: 'Tray worker',
  agent: 'codex',
  state: 'working',
  liveness: 'live',
  agentAsleep: true,
  host: 'local',
  worktreeId: null,
  paneKey: null,
  chatSessionId: null,
  startedAt: NOW - 90_000,
  settledAt: null
}

function row(live: OrchestrationSessionWorker) {
  return render(
    <TooltipProvider>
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
    </TooltipProvider>
  )
}

it.each([
  ['no status report', undefined],
  ['an unknown report', 'unknown'],
  ['a stale working report', 'working']
] as const)(
  'shows a sleeping worker with %s as Sleeping, never a running clock',
  (_name, activity) => {
    row({ ...worker, ...(activity ? { activity } : {}) })
    const tray = screen.getByRole('button', { name: /Tray worker/ })
    expect(tray.textContent).toContain('Sleeping')
    expect(tray.textContent).not.toMatch(/\d+s|\d+m/)
    expect(tray.querySelector('[data-event-badge="working"]')).toBeNull()
  }
)

it('keeps a sleeping worker’s waiting state before Sleeping', () => {
  row({ ...worker, activity: 'done', pendingQuestion: true })
  const tray = screen.getByRole('button', { name: /Tray worker/ })
  expect(tray.textContent).toMatch(/Asked Review coordinator a question.*Sleeping/)
})

it('still counts the time of a worker that is not asleep', () => {
  const { agentAsleep: _awake, ...awake } = worker
  row({ ...awake, activity: 'working' })
  const tray = screen.getByRole('button', { name: /Tray worker/ })
  expect(tray.textContent).not.toContain('Sleeping')
  expect(tray.textContent).toMatch(/\d+m|\d+s/)
})
