import { describe, expect, it } from 'vitest'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot
} from '../../../../shared/quibo/control-room-types'
import { allMachinesTarget, liveReadings } from './quibo-computer-readings'
import type { QuiboComputerConnection, QuiboComputerOption } from './quibo-shell-types'

function computer(id: string, connection: QuiboComputerConnection): QuiboComputerOption {
  const isLocal = id === 'local'
  return {
    id,
    label: id,
    subtitle: '',
    target: isLocal ? { kind: 'local' } : { kind: 'environment', environmentId: id },
    online: connection === 'connected',
    connection,
    transport: isLocal ? 'local' : 'tailnet',
    isLocal,
    address: null
  }
}

const HEALTH: QuiboMachineHealth = {
  hostname: 'mini',
  address: '10.0.0.2',
  cpuPercent: 12,
  memoryUsedGb: 8,
  memoryTotalGb: 16,
  memoryFreeGb: 8,
  memoryFreePercent: 50,
  engineOnline: true,
  notionConnected: true,
  workerSlotsActive: 1,
  workerSlotsMax: 4
}

describe('allMachinesTarget', () => {
  it('skips unreachable remotes and uses this computer only when none is connected', () => {
    const local = computer('local', 'connected')
    const dropped = computer('mini', 'offline')
    expect(allMachinesTarget([local, dropped, computer('studio', 'connected')])).toEqual({
      kind: 'environment',
      environmentId: 'studio'
    })
    expect(allMachinesTarget([local, dropped, computer('studio', 'connecting')])).toEqual({
      kind: 'local'
    })
  })
})

describe('liveReadings', () => {
  const readings = {
    health: HEALTH,
    orgs: [
      {
        id: 'o1',
        initials: 'A',
        engineUrl: 'http://127.0.0.1:1',
        error: null,
        name: 'Acme',
        online: true,
        needsYouCount: 1,
        runningAgentsCount: 0,
        openTasksCount: 2
      }
    ],
    snapshot: null
  }

  it('leaves nothing to count or act on once the computer is not connected', () => {
    const ticket = { cardId: 'T-1', ticketId: 't1', ticketTitle: 'One' }
    const snapshot: QuiboOrgSnapshot = {
      org: readings.orgs[0],
      online: true,
      error: null,
      actorKind: 'person',
      notionConnected: false,
      notionDataSourceName: null,
      tickets: [
        {
          id: 't1',
          number: 1,
          cardId: 'T-1',
          title: 'One',
          body: '',
          status: 'needs-approval',
          reason: null,
          workflowName: null,
          updatedAt: ''
        }
      ],
      approvals: [
        {
          ...ticket,
          id: 'a1',
          kind: 'merge',
          summary: '',
          createdAt: '',
          status: 'pending',
          canDecide: true
        }
      ],
      claims: [
        {
          ...ticket,
          machineId: 'm1',
          machineName: 'mini',
          role: 'Builder',
          claimedAt: '',
          expiresAt: '',
          status: 'running'
        }
      ],
      machines: [],
      projects: [],
      syncedAt: ''
    }
    for (const connection of ['connecting', 'offline'] as const) {
      const live = liveReadings(connection, {
        ...readings,
        snapshot,
        otherOrgSnapshots: [snapshot]
      })
      expect(live.otherOrgSnapshots).toEqual([])
      expect(live.snapshot).toMatchObject({ online: false, tickets: [], approvals: [], claims: [] })
      expect(live.orgs[0]).toMatchObject({ name: 'Acme', needsYouCount: 0, openTasksCount: 0 })
    }
  })

  it('drops health and engine status unless the computer is connected', () => {
    expect(liveReadings('connected', readings)).toBe(readings)
    for (const connection of ['connecting', 'reconnecting', 'offline'] as const) {
      const live = liveReadings(connection, readings)
      expect(live.health).toBeNull()
      expect(live.orgs.map((org) => org.online)).toEqual([false])
    }
  })
})
