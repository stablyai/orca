import { expect, it } from 'vitest'
import { parseOrcaAgents } from '../adapters/orca-reply'
import type { HostAgent } from '../bridge/host-contract'
import { buildWorkerList, engineTicketSlug } from './worker-list'

function orcaAgents(folders: string[]): ReturnType<typeof parseOrcaAgents> {
  const terminals = folders.map((folder, i) => ({
    handle: `term_${i}`,
    worktreeId: `repo::/w/${folder}`,
    worktreePath: `/w/${folder}`,
    tabId: `tab${i}`,
    leafId: 'leaf',
    title: 'claude',
    connected: true
  }))
  const worktrees = folders.map((folder, i) => ({
    worktreeId: `repo::/w/${folder}`,
    displayName: folder,
    liveTerminalCount: 1,
    agents: [{ paneKey: `tab${i}:leaf`, state: 'working', agentType: 'claude' }]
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

it("lists the active org's Engine agents by their ticket workspace, under the org cap", () => {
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
  expect(list.hidden).toBe(2)
  expect(list.groups.running.map((w) => [w.role, w.ticketId])).toEqual([
    ['engine', 'T-19'],
    ['engine', 'T-20']
  ])
  expect(buildWorkerList(agents).total).toBe(0)
})
