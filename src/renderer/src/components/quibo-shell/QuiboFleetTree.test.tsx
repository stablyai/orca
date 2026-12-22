// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuiboFleetTree } from './QuiboFleetTree'
import type { QuiboMachineOverview } from './quibo-shell-types'

afterEach(cleanup)

const EMPTY_LIMITS = {
  fiveHourPercent: null,
  fiveHourReset: null,
  weeklyPercent: null,
  weeklyReset: null
}

describe('QuiboFleetTree', () => {
  it('renders machine > org > claims & tickets and hides cancelled canaries', () => {
    const onSelectComputer = vi.fn()
    const onSelectOrg = vi.fn()
    const onSelectSession = vi.fn()
    const fleet: QuiboMachineOverview[] = [
      {
        computer: {
          id: 'local',
          label: 'MacBook Pro',
          subtitle: 'Local',
          target: { kind: 'local' },
          online: true,
          connection: 'connected',
          transport: 'local',
          isLocal: true,
          address: null
        },
        health: null,
        orgs: [],
        snapshot: null,
        otherOrgSnapshots: [],
        claudeLimits: EMPTY_LIMITS
      },
      {
        computer: {
          id: 'mini',
          label: 'Mac mini',
          subtitle: 'connected via Tailscale',
          target: { kind: 'environment', environmentId: 'mini' },
          online: true,
          connection: 'connected',
          transport: 'tailnet',
          isLocal: false,
          address: '100.110.82.11'
        },
        health: {
          hostname: 'Mac mini',
          address: '100.110.82.11',
          cpuPercent: 42,
          memoryUsedGb: 8,
          memoryTotalGb: 16,
          memoryFreeGb: 8,
          memoryFreePercent: 50,
          workerSlotsActive: 1,
          workerSlotsMax: 5,
          engineOnline: true,
          notionConnected: true
        },
        orgs: [
          {
            id: 'lh',
            name: 'Learning Heroes',
            initials: 'LH',
            engineUrl: 'http://100.110.82.11:7742',
            online: true,
            needsYouCount: 0,
            openTasksCount: 2,
            runningAgentsCount: 1,
            error: null
          }
        ],
        snapshot: {
          org: {
            id: 'lh',
            name: 'Learning Heroes',
            initials: 'LH',
            engineUrl: 'http://100.110.82.11:7742',
            online: true,
            needsYouCount: 0,
            openTasksCount: 2,
            runningAgentsCount: 1,
            error: null
          },
          online: true,
          error: null,
          actorKind: 'person',
          notionConnected: true,
          notionDataSourceName: 'Engineering Tasks',
          tickets: [
            {
              id: 't1',
              number: 2192,
              cardId: 'ET-2192',
              title: 'Checkout UI',
              body: '',
              status: 'running',
              reason: null,
              workflowName: 'build',
              updatedAt: '2026-01-01T00:00:00.000Z'
            },
            {
              id: 't2',
              number: 9991,
              cardId: 'ET-9991',
              title: 'Canary smoke check',
              body: '',
              status: 'cancelled',
              reason: null,
              workflowName: 'bugfix',
              updatedAt: '2026-01-01T00:00:00.000Z'
            }
          ],
          approvals: [],
          claims: [
            {
              ticketId: 't1',
              cardId: 'ET-2192',
              ticketTitle: 'Checkout UI',
              machineId: 'mini',
              machineName: 'Mac mini',
              role: 'ORCHESTRATOR',
              claimedAt: '2026-01-01T00:00:00.000Z',
              expiresAt: '2026-01-01T00:00:00.000Z',
              status: 'running'
            }
          ],
          machines: [],
          projects: [],
          syncedAt: '2026-01-01T00:00:00.000Z'
        },
        otherOrgSnapshots: [],
        claudeLimits: EMPTY_LIMITS
      }
    ]

    render(
      <QuiboFleetTree
        fleet={fleet}
        activeHostId="local"
        activeOrgName="Learning Heroes"
        sessionTabs={[{ id: 's1', label: 'Oracle', active: true, live: true }]}
        cloudSessions={{}}
        onOpenCloudSession={vi.fn()}
        onTeleport={vi.fn()}
        onSelectComputer={onSelectComputer}
        onSelectOrg={onSelectOrg}
        onSelectSession={onSelectSession}
      />
    )

    expect(screen.getByText('Local (MacBook Pro)')).toBeTruthy()
    expect(screen.getByText('Mac mini')).toBeTruthy()
    expect(screen.getByText('Learning Heroes')).toBeTruthy()
    expect(screen.getByText('ET-2192 · ORCHESTRATOR')).toBeTruthy()
    expect(screen.getByText('ET-2192 Checkout UI')).toBeTruthy()
    expect(screen.queryByText(/ET-9991/)).toBeNull()

    fireEvent.click(screen.getByText('Oracle'))
    expect(onSelectSession).toHaveBeenCalledWith('s1')
    fireEvent.click(screen.getByText('Learning Heroes'))
    expect(onSelectComputer).toHaveBeenCalledWith('mini')
    expect(onSelectOrg).toHaveBeenCalledWith('Learning Heroes')
  })
})
