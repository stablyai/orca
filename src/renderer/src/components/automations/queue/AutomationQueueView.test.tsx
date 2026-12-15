// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  AutomationQueueFlow,
  AutomationQueueStatus
} from '../../../../../shared/automations/queue/automation-queue-types'
import { AutomationQueueView, type AutomationQueueViewProps } from './AutomationQueueView'

afterEach(() => {
  cleanup()
})

const NOW = Date.UTC(2026, 11, 1, 18, 52)

function flow(overrides: Partial<AutomationQueueFlow>): AutomationQueueFlow {
  return {
    id: 'flow-1',
    kind: 'harness',
    status: 'running',
    label: 'OP-203',
    title: 'Medidas ocultas vuelven a salir',
    flowName: 'Ticket automático',
    worktreeId: 'repo::/work/auto-tickets-1',
    workspacePath: '/work/auto-tickets-1',
    workspaceName: 'auto-tickets-1',
    repoName: 'Panel',
    startedAt: NOW - 47 * 60_000,
    endedAt: null,
    steps: [
      {
        nodeId: 'take',
        title: 'Take',
        state: 'done',
        startedAt: NOW - 46 * 60_000,
        endedAt: NOW - 38 * 60_000
      },
      {
        nodeId: 'repro',
        title: 'Reproduce',
        state: 'current',
        startedAt: NOW - 38 * 60_000,
        endedAt: null
      },
      { nodeId: 'plan', title: 'Plan', state: 'todo', startedAt: null, endedAt: null }
    ],
    agent: 'claude',
    activity: ['Sondeo la API de dev'],
    error: null,
    ...overrides
  }
}

const status: AutomationQueueStatus = {
  automationId: 'auto-1',
  maxParallelRuns: 2,
  nextRunAt: NOW + 13 * 60_000,
  activeCount: 1,
  running: [flow({})],
  items: [
    {
      id: 'i1',
      label: 'OP-46',
      title: 'Plan pausado con cuenta activa',
      note: 'Paused before',
      repo: 'Backend',
      source: 'resume',
      worktreeId: 'repo::/w',
      addedAt: 1
    },
    { id: 'i2', label: 'OP-193', title: 'Etiqueta H plus', source: 'todo', addedAt: 2 }
  ],
  finished: [
    flow({
      id: 'flow-0',
      label: 'OP-200',
      title: 'PostHog: enviar el sexo',
      status: 'completed',
      endedAt: NOW - 3600_000
    })
  ]
}

function renderView(overrides: Partial<AutomationQueueViewProps> = {}) {
  const actions = {
    refresh: vi.fn(),
    add: vi.fn(async () => true),
    remove: vi.fn(),
    move: vi.fn(),
    stopFlow: vi.fn()
  }
  const onParallelChange = vi.fn()
  render(
    <TooltipProvider>
      <AutomationQueueView
        choices={[{ key: 'row-1', name: 'Tickets de Brandon' }]}
        selectedKey="row-1"
        onSelect={vi.fn()}
        automation={{
          name: 'Tickets de Brandon',
          hostLabel: 'Topoductor',
          scheduleLabel: 'Every hour'
        }}
        status={status}
        loading={false}
        error={null}
        now={NOW}
        parallelPending={false}
        onParallelChange={onParallelChange}
        onEditAutomation={vi.fn()}
        onOpenWorkspace={vi.fn()}
        actions={actions}
        {...overrides}
      />
    </TooltipProvider>
  )
  return { actions, onParallelChange }
}

describe('AutomationQueueView', () => {
  it('renders running flows with their steps, a free slot, the queue and finished flows', () => {
    renderView()

    const running = screen.getByRole('region', { name: 'Running' })
    expect(within(running).getByText('1 of 2')).toBeInTheDocument()
    expect(within(running).getByText('OP-203')).toBeInTheDocument()
    expect(within(running).getByText('/work/auto-tickets-1')).toBeInTheDocument()
    expect(within(running).getByText('Reproduce').closest('li')).toHaveAttribute(
      'aria-current',
      'step'
    )
    expect(within(running).getByText('Free slot')).toBeInTheDocument()
    expect(within(running).getByText('OP-46 can start at the next check')).toBeInTheDocument()

    const upNext = screen.getByRole('region', { name: 'Up next' })
    expect(
      within(upNext)
        .getAllByRole('listitem')
        .map((item) => item.getAttribute('aria-label'))
    ).toEqual(['OP-46', 'OP-193'])
    expect(within(upNext).getByText('Resume')).toBeInTheDocument()
    expect(within(upNext).getByText('To do')).toBeInTheDocument()

    const finished = screen.getByRole('region', { name: 'Finished' })
    expect(within(finished).getByText('OP-200')).toBeInTheDocument()
    expect(within(finished).getByText('Done')).toBeInTheDocument()
  })

  it('writes the parallel limit through the stepper and warns above one flow', async () => {
    const { onParallelChange } = renderView()

    await userEvent.click(screen.getByRole('button', { name: 'More parallel flows' }))
    await userEvent.click(screen.getByRole('button', { name: 'Fewer parallel flows' }))

    expect(onParallelChange.mock.calls).toEqual([[3], [1]])
    expect(screen.getByRole('status')).toHaveTextContent('2')
    expect(screen.getByText(/2–3 GB of memory/)).toBeInTheDocument()
  })

  it('moves and removes queue items', async () => {
    const { actions } = renderView()
    const upNext = screen.getByRole('region', { name: 'Up next' })
    const second = within(upNext).getByRole('listitem', { name: 'OP-193' })

    await userEvent.click(within(second).getByRole('button', { name: 'Move up' }))
    await userEvent.click(within(second).getByRole('button', { name: 'Remove from queue' }))

    expect(actions.move).toHaveBeenCalledWith('i2', 0)
    expect(actions.remove).toHaveBeenCalledWith('i2')
    expect(within(second).getByRole('button', { name: 'Move down' })).toBeDisabled()
  })

  it('shows empty states when nothing runs and the queue is empty', () => {
    renderView({
      status: { ...status, maxParallelRuns: null, running: [], items: [], finished: [] }
    })

    expect(screen.getByText('No flows are running.')).toBeInTheDocument()
    expect(screen.getByText(/The queue is empty/)).toBeInTheDocument()
    expect(screen.getByText(/No limit yet/)).toBeInTheDocument()
  })

  it('opens the flow detail sheet and stops the flow from it', async () => {
    const { actions } = renderView()

    await userEvent.click(
      within(screen.getByRole('region', { name: 'Running' })).getByRole('button', {
        name: 'View flow'
      })
    )
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByText('Ticket automático')).toBeInTheDocument()
    expect(within(sheet).getByText('Sondeo la API de dev')).toBeInTheDocument()
    await userEvent.click(within(sheet).getByRole('button', { name: 'Stop flow' }))

    expect(actions.stopFlow).toHaveBeenCalledWith('flow-1')
  })
})
