import { describe, expect, it } from 'vitest'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'
import {
  collectQuiboWorkItems,
  countNeedsYou,
  mergeFleetSnapshot,
  taskLaunchTicket,
  withFleetNeedsYouCounts
} from './quibo-work-items'

function computer(id: string): QuiboComputerOption {
  return {
    id,
    label: id,
    subtitle: '',
    target: id === 'local' ? { kind: 'local' } : { kind: 'environment', environmentId: id },
    online: true,
    connection: 'connected',
    transport: 'network',
    isLocal: id === 'local',
    address: null
  }
}

// Every engine numbers from the same ids, so only the source tells the items apart.
function snapshot(orgName: string): QuiboOrgSnapshot {
  const ticket = (id: string, status: string) => ({
    id,
    number: 1,
    cardId: id,
    title: id,
    body: '',
    status,
    reason: null,
    workflowName: null,
    updatedAt: ''
  })
  return {
    org: {
      id: orgName,
      name: orgName,
      initials: '',
      engineUrl: '',
      online: true,
      needsYouCount: 0,
      openTasksCount: 0,
      runningAgentsCount: 0,
      error: null
    },
    online: true,
    error: null,
    actorKind: 'person',
    notionConnected: false,
    notionDataSourceName: null,
    tickets: [ticket('t1', 'needs-approval'), ticket('t2', 'needs-owner')],
    approvals: [
      {
        id: 'a1',
        ticketId: 't1',
        cardId: 't1',
        ticketTitle: '',
        kind: 'merge',
        summary: '',
        createdAt: '',
        status: 'pending',
        canDecide: true
      }
    ],
    claims: [],
    machines: [],
    projects: [],
    syncedAt: ''
  }
}

function overview(id: string, orgName: string): QuiboMachineOverview {
  return {
    computer: computer(id),
    health: null,
    orgs: [],
    snapshot: snapshot(orgName),
    otherOrgSnapshots: [],
    claudeLimits: {
      fiveHourPercent: null,
      fiveHourReset: null,
      weeklyPercent: null,
      weeklyReset: null
    }
  }
}

const physicalComputers = ['local', 'mini', 'studio'].map(computer)

describe('collectQuiboWorkItems', () => {
  it('sends each All Machines item to the computer and organisation it came from', () => {
    const items = collectQuiboWorkItems({
      allMachines: true,
      fleet: [overview('local', 'Acme'), overview('mini', 'Acme'), overview('studio', 'Side')],
      loaded: { snapshot: snapshot('Acme'), computerId: 'mini' },
      physicalComputers
    })
    const expected = [
      { target: { kind: 'local' }, orgName: 'Acme' },
      { target: { kind: 'environment', environmentId: 'mini' }, orgName: 'Acme' },
      { target: { kind: 'environment', environmentId: 'studio' }, orgName: 'Side' }
    ]
    expect(items.approvals.map((a) => a.source)).toMatchObject(expected)
    expect(items.gateTickets.map((ticket) => ticket.source)).toMatchObject(expected)
    expect(items.gateTickets.map((ticket) => ticket.key)).toEqual([
      'local:t2',
      'mini:t2',
      'studio:t2'
    ])
  })

  it('uses the computer that served the snapshot, not the selected one', () => {
    const items = collectQuiboWorkItems({
      allMachines: false,
      fleet: [overview('mini', 'Acme')],
      loaded: { snapshot: snapshot('Acme'), computerId: 'local' },
      physicalComputers
    })
    expect(items.approvals.map((a) => a.source?.target)).toEqual([{ kind: 'local' }])
  })

  it('leaves the source empty when the computer is no longer known', () => {
    const items = collectQuiboWorkItems({
      allMachines: true,
      fleet: [overview('removed', 'Acme')],
      loaded: null,
      physicalComputers
    })
    expect(items.approvals.map((a) => a.source)).toEqual([null])
    expect(items.gateTickets.map((ticket) => ticket.source)).toEqual([null])
  })

  it('counts an engine shared by two computers once, and separate engines apart', () => {
    const uuid = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`
    const shared = (canDecide: boolean): QuiboOrgSnapshot => {
      const base = snapshot('Acme')
      return {
        ...base,
        tickets: base.tickets.map((ticket, i) => ({ ...ticket, id: uuid(i) })),
        approvals: base.approvals.map((a) => ({ ...a, id: uuid(9), ticketId: uuid(0), canDecide }))
      }
    }
    const input = {
      allMachines: true,
      fleet: [
        { ...overview('local', 'Acme'), snapshot: shared(false) },
        {
          ...overview('mini', 'Acme'),
          snapshot: shared(true),
          otherOrgSnapshots: [snapshot('Side')]
        },
        overview('studio', 'Acme')
      ],
      loaded: null,
      physicalComputers
    }
    const items = collectQuiboWorkItems(input)
    expect(items.approvals.map((a) => a.source?.computerId)).toEqual(['mini', 'studio'])
    expect(countNeedsYou(items)).toBe(4)
    const orgs = [snapshot('Acme').org, snapshot('Side').org]
    expect(withFleetNeedsYouCounts(orgs, input).map((org) => org.needsYouCount)).toEqual([4, 2])
  })
})

describe('taskLaunchTicket', () => {
  it('launches only on the one computer that owns the id, never a guess', () => {
    const single = collectQuiboWorkItems({
      allMachines: false,
      fleet: [],
      loaded: { snapshot: snapshot('Acme'), computerId: 'mini' },
      physicalComputers
    })
    expect(taskLaunchTicket(single, 't2')?.source).toMatchObject({
      target: { kind: 'environment', environmentId: 'mini' }
    })
    const all = collectQuiboWorkItems({
      allMachines: true,
      fleet: [overview('local', 'Acme'), overview('mini', 'Acme')],
      loaded: null,
      physicalComputers
    })
    expect(taskLaunchTicket(all, 't2')?.source).toBeNull()
    expect(taskLaunchTicket(all, 'missing')).toBeNull()
  })
})

describe('mergeFleetSnapshot', () => {
  it('adds up one organisation over its computers, with a shared ticket counted once', () => {
    const shared = '6f1c2b1e-8f0a-4a43-9f6e-2d8f5f0b7a11'
    const withShared = (id: string, orgName: string): QuiboMachineOverview => {
      const entry = overview(id, orgName)
      const [ticket] = entry.snapshot!.tickets
      return {
        ...entry,
        snapshot: {
          ...entry.snapshot!,
          tickets: [...entry.snapshot!.tickets, { ...ticket, id: shared, status: 'open' }]
        }
      }
    }
    const fleet = [withShared('local', 'Acme'), withShared('mini', 'Acme'), overview('lab', 'Side')]
    const input = {
      allMachines: true,
      orgName: 'Acme',
      fleet,
      loaded: null,
      physicalComputers: fleet.map((entry) => entry.computer)
    }
    const merged = mergeFleetSnapshot(fleet[0].snapshot!, collectQuiboWorkItems(input), input)
    expect(merged.tickets.filter(({ id }) => id === shared)).toHaveLength(1)
    expect(merged.org.openTasksCount).toBe(5)
  })
})
