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
    callOrchestrationWorkerServer: vi.fn(async (environmentId: string) => answers[environmentId])
  }
}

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
