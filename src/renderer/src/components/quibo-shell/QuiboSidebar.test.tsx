// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuiboSidebar } from './QuiboSidebar'

afterEach(cleanup)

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

const activeOrg = {
  id: 'lh',
  name: 'Learning Heroes',
  initials: 'LH',
  engineUrl: 'http://100.110.82.11:7742',
  online: true,
  needsYouCount: 0,
  openTasksCount: 11,
  runningAgentsCount: 0,
  error: null
}

describe('QuiboSidebar live agent counts', () => {
  it('keeps Workers footer and Agents badge on the same live session count', () => {
    render(
      <QuiboSidebar
        activeOrg={activeOrg}
        header={{
          orgs: [activeOrg],
          notionConnected: false,
          appCount: 0,
          orgSettingsAvailable: true,
          onSelectOrg: vi.fn(),
          onOpenSettings: vi.fn(),
          onOpenApps: vi.fn(),
          onOpenBudgets: vi.fn()
        }}
        section="home"
        onSelectSection={vi.fn()}
        onOpenAccounts={vi.fn()}
        health={health}
        healthChecking={false}
        lastSyncedAt={1_700_000_000_000}
        needsYouCount={0}
        runningSessionsCount={4}
        openTasksCount={11}
      />
    )

    expect(screen.getByTestId('quibo-sidebar-workers').textContent).toMatch(/Workers:\s*4\s*\/\s*5/)
    expect(screen.getByTestId('quibo-nav-agents').textContent).toMatch(/4/)
  })
})
