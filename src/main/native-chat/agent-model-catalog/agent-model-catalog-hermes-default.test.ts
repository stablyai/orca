import { expect, it, onTestFinished, vi } from 'vitest'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'
import {
  agentReadsProjectModelConfig,
  workspaceMayOverrideDefaultModel
} from './agent-project-model-override'

const HOME = { variable: 'HERMES_HOME', path: '/account' }

function hermesCatalog() {
  const listed: AgentModelCatalogSuccess = {
    origin: 'probe',
    models: ['model-a', 'model-b'].map((id) => ({ id, label: id, isDefault: false, efforts: [] })),
    configured: { model: 'model-b' }
  }
  const resolve = vi.fn<NonNullable<AgentModelCatalogProbe['resolve']>>(async (_home, cwd) => ({
    identity: { command: 'hermes', cwd },
    run: async () => listed
  }))
  const probe: AgentModelCatalogProbe = Object.assign(async () => listed, { resolve })
  const discovery = HERMES_LAUNCH_SPEC.modelDiscovery
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore({ now: () => 1000 }),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    agentReadsProjectModelConfig,
    workspaceMayOverrideDefaultModel,
    listingNamesConfiguredModel: new Set(
      discovery.kind !== 'unavailable' && discovery.listingNamesConfiguredModel ? ['hermes'] : []
    ),
    listsOnDemand: new Set(['hermes']),
    probes: { hermes: probe }
  })
  onTestFinished(() => service.stop())
  return service
}

it('preselects the configured Hermes model with and without a workspace', async () => {
  for (const extra of [{}, { workspacePath: '/repo' }]) {
    const catalog = hermesCatalog()
    const params = { agent: 'hermes', waitForListing: true, ...extra }
    const read = await catalog.read(params)
    expect(read.origin).toBe('probe')
    if (read.origin !== 'unknown') {
      expect(read.listingInProgress).toBeUndefined()
      expect(read.listingNamesConfiguredModel).toBe(true)
      expect(read.defaultHoldsInEveryWorkspace).toBe(true)
      expect(read.models.filter((model) => model.isDefault).map((model) => model.id)).toEqual([
        'model-b'
      ])
    }
  }
})
