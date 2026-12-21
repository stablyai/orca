import { expect, it } from 'vitest'
import { parseOrcaAgents } from '../adapters/orca-reply'
import type { HostAgent } from '../bridge/host-contract'
import { buildWorkerList, engineTicketSlug } from './worker-list'

function orcaAgents(
  folders: string[],
  states: string[] = folders.map(() => 'working'),
  root = '/w'
): ReturnType<typeof parseOrcaAgents> {
  const terminals = folders.map((folder, i) => ({
    handle: `term_${i}`,
    worktreeId: `repo::${root}/${folder}`,
    worktreePath: `${root}/${folder}`,
    tabId: `tab${i}`,
    leafId: 'leaf',
    title: 'claude',
    connected: true
  }))
  const worktrees = folders.map((folder, i) => ({
    worktreeId: `repo::${root}/${folder}`,
    displayName: folder,
    liveTerminalCount: 1,
    agents: [{ paneKey: `tab${i}:leaf`, state: states[i], agentType: 'claude' }]
  }))
  const envelope = (result: unknown): string => JSON.stringify({ ok: true, result })
  return parseOrcaAgents(envelope({ terminals }), envelope({ worktrees }))
}

const legacy: HostAgent = {
  paneId: 'herdr-1',
  seatId: 's1',
  name: 'worker-et-3460-merge',
  kind: 'claude',
  cwd: null,
  status: 'idle',
  alive: true
}

it("lists the active org's Engine agents by their ticket workspace, never hiding a working one past the cap", () => {
  const agents = orcaAgents([
    'quibo-ticket-19-aaaa1111',
    'quibo-ticket-20-bbbb2222-2',
    'quibo-ticket-21-cccc3333',
    'quibo-ticket-7-dddd4444'
  ])
  expect(agents.map((a) => a.name)).toEqual([
    'quibo-ticket-19-aaaa1111',
    'quibo-ticket-20-bbbb2222-2',
    'quibo-ticket-21-cccc3333',
    'quibo-ticket-7-dddd4444'
  ])
  const engineTickets = new Set(
    [
      { id: 'aaaa1111-0000-4000-8000-000000000000', number: 19 },
      { id: 'BBBB2222-0000-4000-8000-000000000000', number: 20 },
      { id: 'cccc3333-0000-4000-8000-000000000000', number: 21 }
    ].map(engineTicketSlug)
  )
  const list = buildWorkerList([...agents, legacy], {
    max: 2,
    engineTickets
  })
  expect(list.total).toBe(4)
  expect(list.hidden).toBe(1)
  expect(list.groups.running.map((w) => [w.role, w.ticketId])).toEqual([
    ['engine', 'T-19'],
    ['engine', 'T-20'],
    ['engine', 'T-21']
  ])
  expect(buildWorkerList(agents).total).toBe(0)
})

it('counts only working agents of the active org against the cap, idle and done apart', () => {
  const tickets = [19, 20, 21, 22].map((number) => ({
    id: `${String(number).repeat(4)}0000-0000-4000-8000-000000000000`,
    number
  }))
  const slugs = tickets.map(engineTicketSlug)
  const folders = slugs.map((slug) => `quibo-${slug}`)
  const engine = orcaAgents(folders, ['working', 'working', 'done', 'blocked'])
  // Another org's Engine run, and seat workers in and out of this org's project folders.
  const otherOrg = orcaAgents(['quibo-ticket-5-eeee5555'])
  const seat = (name: string, cwd: string, status: HostAgent['status']): HostAgent => ({
    ...legacy,
    paneId: `herdr-${name}`,
    name,
    cwd,
    status
  })
  const list = buildWorkerList(
    [
      ...engine,
      ...otherOrg,
      seat('worker-q-1', 'C:\\Repos\\Quibo\\sub', 'working'),
      seat('worker-q-2', '/srv/quibo', 'idle'),
      seat('worker-lh-1', '/srv/learning-heroes', 'working'),
      seat('worker-lh-2', '/srv/quibo-other', 'working')
    ],
    {
      max: 2,
      engineTickets: new Set(slugs),
      projectFolders: ['c:/repos/quibo/', '/srv/quibo']
    }
  )
  expect(list.working).toBe(3)
  expect(list.idle).toBe(2)
  expect(list.total).toBe(6)
  expect(list.hidden).toBe(3)
  expect(list.groups.running.map((w) => w.name)).toEqual([
    'quibo-ticket-19-19191919',
    'quibo-ticket-20-20202020',
    'worker-q-1'
  ])
})
