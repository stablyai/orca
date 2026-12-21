// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuiboControlRoomHome } from './QuiboControlRoomHome'

afterEach(cleanup)

describe('QuiboControlRoomHome', () => {
  it('renders Needs you approval cards and triggers Approve action', () => {
    const onApprove = vi.fn()
    const onNavigate = vi.fn()
    render(
      <QuiboControlRoomHome
        activeComputer={{
          id: 'mini',
          label: 'Mac mini',
          subtitle: 'connected via Tailscale',
          target: { kind: 'environment', environmentId: 'mini' },
          online: true,
          connection: 'connected',
          transport: 'tailnet',
          isLocal: false,
          address: '100.110.82.11'
        }}
        activeOrg={{
          id: 'learning-heroes',
          name: 'Learning Heroes',
          initials: 'LH',
          engineUrl: 'http://100.110.82.11:7742',
          online: true,
          needsYouCount: 1,
          openTasksCount: 4,
          runningAgentsCount: 1,
          error: null
        }}
        snapshot={{
          org: {
            id: 'learning-heroes',
            name: 'Learning Heroes',
            initials: 'LH',
            engineUrl: 'http://100.110.82.11:7742',
            online: true,
            needsYouCount: 1,
            openTasksCount: 4,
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
              number: 3522,
              cardId: 'T-3522',
              title: 'Reuse transcripts-service words/1',
              body: '',
              status: 'needs-approval',
              reason: 'PR ready for review',
              workflowName: 'build-review',
              updatedAt: new Date().toISOString()
            }
          ],
          approvals: [
            {
              id: 'apr-1',
              ticketId: 't1',
              cardId: 'T-3522',
              ticketTitle: 'Reuse transcripts-service words/1',
              kind: 'approval',
              summary: 'PR ready for review',
              createdAt: new Date().toISOString(),
              status: 'pending',
              canDecide: true
            }
          ],
          claims: [],
          machines: [],
          projects: [],
          syncedAt: new Date().toISOString()
        }}
        health={{
          hostname: 'Mac mini',
          address: '100.110.82.11',
          cpuPercent: 13,
          memoryUsedGb: 6.7,
          memoryTotalGb: 16,
          memoryFreeGb: 9.3,
          memoryFreePercent: 58,
          workerSlotsActive: 2,
          workerSlotsMax: 5,
          engineOnline: true,
          notionConnected: true
        }}
        automations={[
          { id: 'a1', name: 'Notion ticket watcher', subtitle: 'Every 5m', active: true }
        ]}
        claudeLimits={{
          fiveHourPercent: 37,
          fiveHourReset: 'resets in 25m',
          weeklyPercent: 6,
          weeklyReset: 'resets Mon'
        }}
        runningSessions={[]}
        busyActionId={null}
        actionNotice={null}
        onNavigate={onNavigate}
        onApprove={onApprove}
        onRefresh={() => {}}
      />
    )
    expect(screen.getByText('Control room')).toBeTruthy()
    expect(screen.getByText('Reuse transcripts-service words/1')).toBeTruthy()
    expect(screen.getByText('Notion ticket watcher')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onApprove).toHaveBeenCalledWith('apr-1')
  })

  it('renders side-by-side health cards and aggregated approvals in All Machines mode', () => {
    render(
      <QuiboControlRoomHome
        activeComputer={{
          id: 'all',
          label: 'All Machines',
          subtitle: '2 computers',
          target: { kind: 'local' },
          online: true,
          connection: 'connected',
          transport: 'network',
          isLocal: false,
          isAllMachines: true,
          address: null
        }}
        activeOrg={null}
        snapshot={null}
        health={null}
        fleet={[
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
            health: {
              hostname: 'MacBook Pro',
              address: null,
              cpuPercent: 18,
              memoryUsedGb: 9,
              memoryTotalGb: 16,
              memoryFreeGb: 7,
              memoryFreePercent: 44,
              workerSlotsActive: 1,
              workerSlotsMax: 5,
              engineOnline: true,
              notionConnected: false
            },
            orgs: [],
            snapshot: null,
            claudeLimits: {
              fiveHourPercent: null,
              fiveHourReset: null,
              weeklyPercent: null,
              weeklyReset: null
            }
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
              cpuPercent: 52,
              memoryUsedGb: 10,
              memoryTotalGb: 16,
              memoryFreeGb: 6,
              memoryFreePercent: 38,
              workerSlotsActive: 3,
              workerSlotsMax: 5,
              engineOnline: true,
              notionConnected: true
            },
            orgs: [],
            snapshot: null,
            claudeLimits: {
              fiveHourPercent: null,
              fiveHourReset: null,
              weeklyPercent: null,
              weeklyReset: null
            }
          }
        ]}
        automations={[]}
        claudeLimits={{
          fiveHourPercent: null,
          fiveHourReset: null,
          weeklyPercent: null,
          weeklyReset: null
        }}
        runningSessions={[]}
        busyActionId={null}
        actionNotice={null}
        onNavigate={() => {}}
        onApprove={() => {}}
        onRefresh={() => {}}
      />
    )
    expect(screen.getByTestId('all-machines-health-grid')).toBeTruthy()
    expect(screen.getByTestId('machine-health-card-local')).toBeTruthy()
    expect(screen.getByTestId('machine-health-card-mini')).toBeTruthy()
  })
})
