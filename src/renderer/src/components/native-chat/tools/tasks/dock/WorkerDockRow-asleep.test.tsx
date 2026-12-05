// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { WorkerDockRow, type WorkerDockRowView } from './WorkerDockRow'
import { withCurrentLifecycle } from './worker-dock-current-lifecycle'

afterEach(cleanup)

const row: WorkerDockRowView = {
  id: 'ctx_asleep',
  dispatchId: 'ctx_asleep',
  source: 'reviewer',
  kind: 'worker',
  name: 'Dock worker',
  title: 'Dock worker',
  model: null,
  state: 'coordinator',
  changedAt: 1,
  startedAt: null,
  reason: null,
  settlement: null,
  resultId: null,
  stoppable: false,
  ownerActionsAvailable: true,
  agentAsleep: true
}

function show(view: WorkerDockRowView) {
  render(
    <TooltipProvider>
      <WorkerDockRow
        row={view}
        mixed={false}
        visible
        pending={false}
        onOpen={() => {}}
        onAction={() => {}}
      />
    </TooltipProvider>
  )
  return screen.getByRole('button', { name: /Dock worker/ })
}

it('shows a sleeping worker’s last state, then Sleeping', () => {
  expect(show(row).textContent).toMatch(/Waiting on coordinator.*Sleeping/)
})

it('shows a plain idle sleeping worker as Sleeping alone', () => {
  const text = show({ ...row, state: 'idle' }).textContent ?? ''
  expect(text).toContain('Sleeping')
  expect(text).not.toContain('Idle')
})

it('takes sleeping from the current lifecycle over a cached detail, both ways', () => {
  const { agentAsleep: _cached, ...awake } = row
  const identity = {
    id: row.id,
    hasModel: false,
    dispatchId: row.dispatchId,
    state: row.state,
    settlement: row.settlement,
    changedAt: 2,
    ownerActionsAvailable: true
  }
  expect(withCurrentLifecycle(awake, { ...identity, agentAsleep: true }).agentAsleep).toBe(true)
  expect(withCurrentLifecycle(row, identity)).not.toHaveProperty('agentAsleep')
  // Only sleeping changed: the cached detail is still replaced.
  expect(
    withCurrentLifecycle(awake, { ...identity, changedAt: row.changedAt, agentAsleep: true })
      .agentAsleep
  ).toBe(true)
})
