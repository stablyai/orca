import { expect, it } from 'vitest'
import { parseHerdrAgents } from '../adapters/herdr'
import { parseOrcaAgents } from '../adapters/orca-reply'
import type { HostAgent } from '../bridge/host-contract'
import { buildWorkerList, engineTicketSlug } from './worker-list'
import { orgTicketIds, remoteKey, type OrgProject } from './worker-org'
import { createRemoteReader } from './worker-remotes'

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
      org: {
        ticketIds: new Set(),
        projects: ['c:/repos/quibo/', '/srv/quibo'].map((folder) => ({
          repo: null,
          folder,
          remoteUrl: null
        })),
        remotes: new Map()
      }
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

it('gives ssh, scp and https remotes of one repository the same key', () => {
  for (const url of [
    'git@github.com:Acme/Quibo.git',
    'git@github.com-work:acme/quibo.git',
    'https://user:token@GitHub.com/acme/quibo/',
    'ssh://git@ssh.github.com:443/acme/quibo.git'
  ]) {
    expect(remoteKey(url)).toBe('github.com/acme/quibo')
  }
  for (const path of ['C:\\Repos\\quibo', 'c:/repos/quibo', '\\\\nas\\quibo', '/srv/quibo', '']) {
    expect(remoteKey(path)).toBeNull()
  }
})

/** `herdr agent list` rows, and `git config` answers by folder. */
async function placed(
  panes: [name: string, cwd: string | null][],
  origins: Record<string, string>,
  projects: Pick<OrgProject, 'repo' | 'folder'>[],
  tickets: { number: number; title: string }[] = []
) {
  const agents = parseHerdrAgents(
    JSON.stringify({
      id: 'cli:agent:list',
      result: {
        type: 'agent_list',
        agents: panes.map(([name, cwd], i) => ({
          agent: 'claude',
          agent_status: 'working',
          cwd,
          foreground_cwd: cwd,
          name,
          pane_id: `w1:p${i}`,
          workspace_id: `w${i}`
        }))
      }
    })
  )
  const reader = createRemoteReader({
    run: async ({ args = [] }) => {
      const url = origins[args[1]]
      return {
        code: url ? 0 : 1,
        signal: null,
        stdout: url ? `${url}\n` : '',
        stderr: '',
        timedOut: false,
        outputTruncated: false
      }
    }
  })
  const list = buildWorkerList(agents, {
    org: {
      ticketIds: orgTicketIds(tickets),
      projects: await reader.projects(projects),
      remotes: await reader.agents(agents, async () => new Map())
    }
  })
  return {
    org: list.groups.running.map((worker) => worker.name),
    working: list.working,
    unassigned: list.unassigned.map((worker) => worker.name)
  }
}

it('scopes herdr workers by the remote of a repo-only project', async () => {
  const origins = {
    '/src/quibo': 'git@github.com:Acme/Quibo.git',
    '/wt/one': 'https://github.com/acme/quibo',
    '/wt/lh': 'git@github.com:acme/learning-heroes.git',
    '/wt/alias': 'git@work:acme/quibo.git'
  }
  const panes: [string, string | null][] = [
    ['worker-a-1', '/wt/one'],
    ['worker-a-2', '/src/quibo/docs'],
    ['worker-lh-1', '/wt/lh'],
    // Another org's ticket 19: the remote outranks a number that both orgs have.
    ['worker-t-19', '/wt/lh'],
    ['worker-q-387-fix', '/not-git'],
    ['worker-x-1', '/not-git'],
    ['worker-x-2', null],
    ['worker-x-3', '/wt/alias']
  ]
  const tickets = [{ number: 19, title: 'Q-387: Filter workers' }]
  expect(await placed(panes, origins, [{ repo: '/src/quibo', folder: null }], tickets)).toEqual({
    org: ['worker-a-1', 'worker-a-2', 'worker-q-387-fix'],
    working: 3,
    unassigned: ['worker-x-1', 'worker-x-2', 'worker-x-3']
  })
})

it('counts no worker against the cap when the engine or a project repo cannot be read', async () => {
  const panes: [string, string][] = [['worker-lh-1', '/wt/lh']]
  const origins = { '/wt/lh': 'git@github.com:acme/learning-heroes.git' }
  const unknown = { org: [], working: 0, unassigned: ['worker-lh-1'] }
  expect(await placed(panes, origins, [])).toEqual(unknown)
  // The engine's checkout is on another computer.
  expect(await placed(panes, origins, [{ repo: 'D:\\src\\quibo', folder: null }])).toEqual(unknown)
})

it('takes the remote of a pane on an SSH host from the app, never from the same path here', async () => {
  const pane = (repoId: string, path: string, i: number) => ({
    handle: `term_${i}`,
    worktreeId: `${repoId}::${path}`,
    worktreePath: path,
    tabId: `tab${i}`,
    leafId: 'leaf',
    title: `worker-r-${i}`,
    connected: true,
    executionHostId: 'ssh:runner',
    agentIdentity: 'claude'
  })
  const terminals = [
    pane('quibo', '/home/ci/quibo', 0),
    pane('lh', 'C:\\ci\\lh', 1),
    pane('gone', '/home/ci/x', 2)
  ]
  const envelope = (result: unknown): string => JSON.stringify({ ok: true, result })
  const agents = parseOrcaAgents(envelope({ terminals }), envelope({ worktrees: [] }))
  const reader = createRemoteReader({
    run: async () => {
      throw new Error('git must not run here')
    }
  })
  const remotes = await reader.agents(
    agents,
    async () =>
      new Map([
        ['quibo', 'git@github.com:acme/quibo.git'],
        ['lh', 'git@github.com:acme/learning-heroes.git']
      ])
  )
  const projects = await reader.projects([{ repo: 'https://github.com/Acme/quibo', folder: null }])
  const list = buildWorkerList(agents, { org: { ticketIds: new Set(), projects, remotes } })
  expect([...list.groups.error, ...list.unassigned].map((worker) => worker.name)).toEqual([
    'worker-r-0',
    'worker-r-2'
  ])
  expect(list.unassigned.map((worker) => worker.name)).toEqual(['worker-r-2'])
})
