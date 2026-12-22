import { describe, expect, it } from 'vitest'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import { collectQuiboAttention } from './quibo-attention-items'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'
import { collectQuiboWorkItems } from './quibo-work-items'

const uuid = (number: number): string => `0000000${number}-0000-4000-8000-000000000000`
const org = {
  id: 'acme',
  name: 'Acme',
  initials: 'AC',
  engineUrl: '',
  online: true,
  needsYouCount: 0,
  openTasksCount: 0,
  runningAgentsCount: 0,
  error: null
}
const failing = (prState: 'open' | 'merged') => ({
  sourceUrl: null,
  branch: null,
  prNumber: 9,
  prUrl: null,
  prState,
  ciState: 'failing' as const,
  ciUrl: null,
  previewUrl: null,
  ciFirstPassed: null,
  reviewRounds: null,
  mergedAt: null,
  revertedBy: null,
  checkedAt: null
})
const ticket = (
  number: number,
  status: string,
  facts: ReturnType<typeof failing> | null = null
) => ({
  id: uuid(number),
  number,
  cardId: `T-${number}`,
  title: `Ticket ${number}`,
  body: '',
  status,
  reason: null,
  workflowName: null,
  updatedAt: '2026-01-01T00:00:00.000Z',
  facts
})
const approval = (id: number, number: number) => ({
  id: uuid(id),
  ticketId: uuid(number),
  cardId: `T-${number}`,
  ticketTitle: `Ticket ${number}`,
  kind: 'merge',
  summary: 'Merge it',
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'pending',
  canDecide: true
})
const claim = (number: number, status: string) => ({
  ticketId: uuid(number),
  cardId: `T-${number}`,
  ticketTitle: `Ticket ${number}`,
  machineId: 'm',
  machineName: 'm',
  role: 'implementer',
  claimedAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2026-01-01T00:00:00.000Z',
  status
})

const SNAPSHOT: QuiboOrgSnapshot = {
  org,
  online: true,
  error: null,
  actorKind: 'member',
  notionConnected: false,
  notionDataSourceName: null,
  tickets: [
    ticket(1, 'needs-approval', failing('open')),
    ticket(2, 'needs-owner'),
    ticket(3, 'waiting', failing('open')),
    ticket(4, 'running', failing('open')),
    ticket(5, 'done', failing('merged')),
    ticket(6, 'waiting')
  ],
  approvals: [approval(8, 1), approval(9, 1)],
  claims: [claim(1, 'needs-approval'), claim(3, 'waiting'), claim(4, 'running')],
  machines: [],
  projects: [],
  unread: [],
  syncedAt: '2026-01-01T00:00:00.000Z'
}

const computer = (id: string, more: Partial<QuiboComputerOption> = {}): QuiboComputerOption => ({
  id,
  label: id,
  subtitle: '',
  target: id === 'local' ? { kind: 'local' } : { kind: 'environment', environmentId: id },
  online: true,
  connection: 'connected',
  transport: 'network',
  isLocal: id === 'local',
  address: null,
  ...more
})
const overview = (
  option: QuiboComputerOption,
  snapshot: QuiboOrgSnapshot | null
): QuiboMachineOverview => ({
  computer: option,
  health: null,
  orgs: snapshot ? [org] : [],
  orgsAnswered: snapshot !== null,
  snapshot,
  otherOrgSnapshots: [],
  claudeLimits: {
    fiveHourPercent: null,
    fiveHourReset: null,
    weeklyPercent: null,
    weeklyReset: null
  }
})

function attention(snapshot: QuiboOrgSnapshot | null, fleet?: QuiboMachineOverview[]) {
  const allMachines = fleet !== undefined
  return collectQuiboAttention({
    activeComputer: computer(allMachines ? 'all' : 'local', { isAllMachines: allMachines }),
    activeOrg: org,
    orgsLoading: false,
    orgsFailed: false,
    snapshot,
    fleet: fleet ?? [],
    workItems: collectQuiboWorkItems({
      allMachines,
      fleet: fleet ?? [],
      loaded: snapshot && { snapshot, computerId: 'local' },
      physicalComputers: fleet?.map((entry) => entry.computer) ?? [computer('local')]
    })
  })
}

const EXPECTED = ['approvals T-1', 'approvals T-2', 'waiting T-3', 'failed-ci T-4']
const listed = ({ items }: ReturnType<typeof attention>): string[] =>
  items.map(({ group, cardId }) => `${group} ${cardId}`)

describe('collectQuiboAttention', () => {
  it('lists each ticket once, in the first group that applies', () => {
    const result = attention(SNAPSHOT)
    expect(listed(result)).toEqual(EXPECTED)
    expect(result).toMatchObject({ unread: [], older: [], loading: false })
  })

  it('lists a ticket once when two computers report it', () => {
    const fleet = [overview(computer('local'), SNAPSHOT), overview(computer('mini'), SNAPSHOT)]
    expect(listed(attention(SNAPSHOT, fleet))).toEqual(EXPECTED)
  })

  it('never reads as all clear when a source could not be read', () => {
    const empty = { ...SNAPSHOT, tickets: [], approvals: [], claims: [] }
    expect(attention({ ...empty, unread: ['claims'] }).unread).toEqual(['local'])
    expect(attention({ ...empty, online: false, error: 'refused' }).unread).toEqual(['local'])
    expect(attention({ ...empty, unread: undefined }).older).toEqual(['local'])
    expect(attention(null).loading).toBe(true)
    const offline = overview(computer('mini', { connection: 'offline', online: false }), null)
    const known = overview(computer('local'), empty)
    expect(attention(empty, [known, offline]).unread).toEqual(['mini'])
  })
})
