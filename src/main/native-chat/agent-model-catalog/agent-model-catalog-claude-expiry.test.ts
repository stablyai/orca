import { expect, it, onTestFinished } from 'vitest'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore, type AgentModelCatalogProbe } from './agent-model-catalog-store'

it('re-lists an expired claude catalog once for concurrent reads', async () => {
  let now = 1_000_000
  let probes = 0
  const listed = ['model-a']
  const run = async () => {
    probes++
    return {
      origin: 'probe' as const,
      models: listed.map((id) => ({ id, label: id, isDefault: id === 'model-a', efforts: [] })),
      complete: true
    }
  }
  const probe: AgentModelCatalogProbe = Object.assign(run, {
    resolve: async (_home: unknown, cwd: string) => ({
      identity: { command: 'claude', cwd },
      inputStamp: 'same-inputs',
      run
    })
  })
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore({ now: () => now }),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/account' }),
    workspaceMayOverrideDefaultModel: async () => false,
    probes: { claude: probe }
  })
  onTestFinished(() => service.stop())
  const read = async () => {
    const result = await service.read({ agent: 'claude', waitForListing: true })
    return result.origin === 'unknown' ? [] : result.models.map((model) => model.id)
  }

  expect(await read()).toEqual(['model-a'])
  listed.push('model-new')

  now += 15 * 60_000 - 1
  expect(await read()).toEqual(['model-a'])
  expect(probes).toBe(1)

  now++
  expect(await Promise.all([read(), read()])).toEqual([
    ['model-a', 'model-new'],
    ['model-a', 'model-new']
  ])
  expect(probes).toBe(2)
})
