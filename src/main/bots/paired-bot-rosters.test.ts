import { beforeEach, expect, it, vi } from 'vitest'
import { pairedBotRosterCache, readPairedBotRosters } from './paired-bot-rosters'

const cloud = vi.hoisted(() => ({ excluded: new Set<string>() }))

// Which saved servers are Orca Cloud workspaces is the cloud module's call; here, a fixed set.
vi.mock('../cloud-workspaces/cloud-bot-host-exclusion', () => ({
  withoutCloudBotHosts: async <T extends { environmentId: string }>(servers: readonly T[]) =>
    servers.filter((server) => !cloud.excluded.has(server.environmentId))
}))

beforeEach(() => {
  cloud.excluded = new Set()
})

const ENTRY = {
  id: 'rel',
  name: 'Bot-Release-Manager',
  agent: 'codex',
  paused: false,
  specialty: 'Cuts releases',
  linked: [],
  chats: { count: 1, home: true }
}

function servers(answers: Record<string, unknown>) {
  return {
    listOrchestrationWorkerServers: async () => [
      { environmentId: 'env-air', name: 'm4 air' },
      { environmentId: 'env-box', name: 'Build Box' },
      { environmentId: 'env-box-2', name: 'Build Box' }
    ],
    callOrchestrationWorkerServer: vi.fn(
      async (environmentId: string, method: string, params: unknown) => {
        expect(method).toBe('bots.roster')
        // Each server's bot list only: no fan-out of its own, and no bot's chats read.
        expect(params).toEqual({ withoutChats: true })
        const answer = answers[environmentId]
        if (answer instanceof Error) {
          throw answer
        }
        return answer
      }
    )
  }
}

it("reads each paired server's bots with the --on that reaches it, and says which can't be read", async () => {
  const runtime = servers({
    'env-air': { bots: [ENTRY, { id: 'broken' }] },
    'env-box': { bots: [] },
    'env-box-2': new Error('not connected')
  })
  expect(await readPairedBotRosters(runtime)).toEqual([
    {
      environmentId: 'env-air',
      server: { name: 'm4 air', on: 'm4 air' },
      bots: [
        {
          id: 'rel',
          name: 'Bot-Release-Manager',
          agent: 'codex',
          paused: false,
          specialty: 'Cuts releases',
          linked: [],
          server: { name: 'm4 air', on: 'm4 air' }
        }
      ]
    },
    // Two servers share a name, so each is reached by its id.
    { environmentId: 'env-box', server: { name: 'Build Box', on: 'env-box' }, bots: [] },
    {
      environmentId: 'env-box-2',
      server: { name: 'Build Box', on: 'env-box-2' },
      unreachable: true
    }
  ])
})

it('answers from the last read without waiting, reads again behind it, and keeps the last answer when a read fails', async () => {
  const answers: Record<string, unknown> = { 'env-air': { bots: [ENTRY] } }
  const runtime = servers(answers)
  const { read } = pairedBotRosterCache(runtime)
  const air = new Set(['env-air'])

  expect(await read(air)).toEqual([
    { environmentId: 'env-air', server: { name: 'm4 air', on: 'm4 air' }, bots: null }
  ])
  await vi.waitFor(async () => expect((await read(air))[0]?.bots?.[0]?.name).toBe(ENTRY.name))

  answers['env-air'] = new Error('not connected')
  const calls = runtime.callOrchestrationWorkerServer.mock.calls.length
  await vi.waitFor(async () => {
    await read(air)
    expect(runtime.callOrchestrationWorkerServer.mock.calls.length).toBeGreaterThan(calls + 1)
  })
  expect((await read(air))[0]?.bots?.[0]?.name).toBe(ENTRY.name)
  const requested = runtime.callOrchestrationWorkerServer.mock.calls.map(([id]) => id)
  expect(new Set(requested)).toEqual(air)
})

it("keeps an unreachable computer's last answer under the name and --on it has now", () => {
  const cache = pairedBotRosterCache(servers({}))
  const entry = { ...ENTRY, agent: 'codex' as const, server: { name: 'M4', on: 'M4' } }
  cache.remember([{ environmentId: 'env-a', server: { name: 'M4', on: 'M4' }, bots: [entry] }])
  cache.remember([
    { environmentId: 'env-a', server: { name: 'Build Box', on: 'env-a' }, unreachable: true }
  ])
  expect(cache.lastRead()).toEqual([
    { environmentId: 'env-a', server: { name: 'Build Box', on: 'env-a' }, bots: [entry] }
  ])
})

it('drops a computer a complete read no longer lists, and keeps all on an empty one', () => {
  const cache = pairedBotRosterCache(servers({}))
  const entry = { ...ENTRY, agent: 'codex' as const, server: { name: 'M4', on: 'M4' } }
  const m4 = { environmentId: 'env-m4', server: { name: 'M4', on: 'M4' }, bots: [entry] }
  const box = { environmentId: 'env-box', server: { name: 'Box', on: 'Box' }, bots: [] }
  cache.remember([m4, box])
  cache.remember([box], { complete: true })
  cache.remember([], { complete: true })
  expect(cache.lastRead()).toEqual([box])
  cache.remember([m4])
  cache.remember([box])
  expect(cache.lastRead()).toEqual([box, m4])
})

it('never reads an Orca Cloud workspace for bots, in a full read or a cached pick', async () => {
  cloud.excluded = new Set(['env-box-2'])
  const runtime = servers({ 'env-air': { bots: [ENTRY] }, 'env-box': { bots: [] } })
  const rosters = await readPairedBotRosters(runtime)
  expect(rosters.map((roster) => roster.environmentId)).toEqual(['env-air', 'env-box'])
  // With the cloud workspace gone, "Build Box" is unique again, so its name reaches it.
  expect(rosters[1].server.on).toBe('Build Box')
  const cached = await pairedBotRosterCache(runtime).read(new Set(['env-box-2', 'env-air']))
  expect(cached.map((roster) => roster.environmentId)).toEqual(['env-air'])
  expect(runtime.callOrchestrationWorkerServer).not.toHaveBeenCalledWith(
    'env-box-2',
    expect.anything(),
    expect.anything(),
    expect.anything()
  )
})
