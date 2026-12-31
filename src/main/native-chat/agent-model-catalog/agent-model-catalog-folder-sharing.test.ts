import { expect, it, onTestFinished, vi } from 'vitest'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'

const success = (id: string): AgentModelCatalogSuccess => ({
  origin: 'probe',
  complete: true,
  models: [{ id, label: id, isDefault: true, efforts: [] }],
  configured: {}
})

it('shares one catalog across workspace paths when content-stamped inputs match', async () => {
  const stamps = new Map([
    ['/project-a', 'stamp-1'],
    ['/project-b', 'stamp-1']
  ])
  const models = new Map([
    ['/project-a', 'model-a'],
    ['/project-b', 'model-b']
  ])
  let probes = 0
  const resolve = vi.fn<NonNullable<AgentModelCatalogProbe['resolve']>>(async (_home, cwd) => ({
    identity: { command: 'opencode2', cwd },
    inputStamp: stamps.get(cwd),
    run: async () => {
      probes += 1
      return success(models.get(cwd)!)
    }
  }))
  const probe: AgentModelCatalogProbe = Object.assign(async () => success('model-a'), { resolve })
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  const service = createAgentModelCatalogService({
    store,
    listsInChatFolder: new Set(['opencode2']),
    contentStampedInChatFolder: new Set(['opencode2']),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'HOME', path: '/account' }),
    workspaceMayOverrideDefaultModel: async () => false,
    probes: { opencode2: probe }
  })
  onTestFinished(() => service.stop())
  const read = (workspacePath: string) =>
    service.read({ agent: 'opencode2', workspacePath, waitForListing: true })
  const ids = (result: Awaited<ReturnType<typeof read>>) =>
    result.origin === 'unknown' ? null : result.models.map((model) => model.id)

  expect(ids(await read('/project-a'))).toEqual(['model-a'])
  expect(probes).toBe(1)

  expect(ids(await read('/project-b'))).toEqual(['model-a'])
  expect(probes).toBe(1)

  expect(ids(await read('/project-a'))).toEqual(['model-a'])
  expect(probes).toBe(1)

  stamps.set('/project-b', 'stamp-2')
  expect(ids(await read('/project-b'))).toEqual(['model-b'])
  expect(probes).toBe(2)
})
