// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuiboControlRoomHome } from './QuiboControlRoomHome'
import { countSprintTasks } from './quibo-sprint-counts'
import type { QuiboWorkItems } from './quibo-work-items'
import type { QuiboComputerOption } from './quibo-shell-types'

afterEach(cleanup)

const computer: QuiboComputerOption = {
  id: 'mini',
  label: 'Mac mini',
  subtitle: 'Local',
  target: { kind: 'local' },
  online: true,
  connection: 'connected',
  transport: 'local',
  isLocal: true,
  address: '100.110.82.11'
}

const health = {
  hostname: 'Mac mini',
  address: '100.110.82.11',
  cpuPercent: 88,
  memoryUsedGb: 10.1,
  memoryTotalGb: 16,
  memoryFreeGb: 5.9,
  memoryFreePercent: 37,
  workerSlotsActive: 0,
  workerSlotsMax: 5,
  engineOnline: true,
  notionConnected: true
}

const emptyWorkItems: QuiboWorkItems = {
  tickets: [],
  approvals: [],
  needsHumanTickets: [],
  gateTickets: []
}

const EMPTY_LIMITS = {
  fiveHourPercent: null,
  fiveHourReset: null,
  weeklyPercent: null,
  weeklyReset: null
}

describe('QuiboControlRoomHome agent counts', () => {
  it('shows the shared live agent count on Agents running and Machine health', () => {
    render(
      <QuiboControlRoomHome
        activeComputer={computer}
        activeOrg={null}
        snapshot={null}
        workItems={emptyWorkItems}
        sprintCounts={countSprintTasks([])}
        health={health}
        automations={[]}
        claudeLimits={EMPTY_LIMITS}
        runningSessions={[
          {
            id: '1',
            title: 'Home 5',
            subtitle: 'Home · Mac mini',
            detail: 'Active terminal session',
            onOpen: vi.fn()
          },
          {
            id: '2',
            title: 'main',
            subtitle: 'quibo · Mac mini',
            detail: 'Active terminal session',
            onOpen: vi.fn()
          },
          {
            id: '3',
            title: 'quibo-ticket-1',
            subtitle: 'quibo · Mac mini',
            detail: 'Active terminal session',
            onOpen: vi.fn()
          },
          {
            id: '4',
            title: 'extra',
            subtitle: 'quibo · Mac mini',
            detail: 'Active terminal session',
            onOpen: vi.fn()
          }
        ]}
        liveAgentCount={4}
        busyActionId={null}
        actionNotice={null}
        onNavigate={vi.fn()}
        onApprove={vi.fn()}
        onRefresh={vi.fn()}
      />
    )

    expect(screen.getByTestId('quibo-home-agents-active').textContent).toMatch(/4\s*active/)
    expect(screen.getByTestId('machine-health-workers').textContent).toMatch(
      /Workers:\s*4\s*\/\s*5/
    )
    expect(screen.getByText('Home 5')).toBeTruthy()
    expect(screen.getByText('main')).toBeTruthy()
    expect(screen.getByText('quibo-ticket-1')).toBeTruthy()
    expect(screen.queryByText('extra')).toBeNull()
  })
})
