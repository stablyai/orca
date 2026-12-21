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
})
