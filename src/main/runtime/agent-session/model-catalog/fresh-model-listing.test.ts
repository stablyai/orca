import { expect, it, onTestFinished, vi } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { createAgentModelCatalogService } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogProbe
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { agentReadsProjectModelConfig } from '../../../native-chat/agent-model-catalog/agent-project-model-override'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { freshCatalogListsModel } from './fresh-model-listing'

const HOME = { variable: 'PI_CODING_AGENT_DIR', path: '/account' }
const ASK = { agent: 'omp', sessionId: 'chat', model: 'provider/added' }

function catalogService() {
  const omp = {
    inputStamp: 'before',
    listing: async (): Promise<void> => {},
    lookup: async (): Promise<void> => {},
    folderSettings: async (): Promise<void> => {},
    listings: 0
  }
  const run = async () => {
    omp.listings += 1
    await omp.listing()
    return {
      origin: 'probe' as const,
      complete: true,
      models: [{ id: ASK.model, label: ASK.model, isDefault: true, efforts: [] }]
    }
  }
  const probe: AgentModelCatalogProbe = Object.assign(run, {
    resolve: async (_home: unknown, cwd?: string) => {
      await omp.lookup()
      return { identity: { command: 'omp', cwd }, inputStamp: omp.inputStamp, run }
    }
  })
  const record = agentSessionRecordFixture({
    sessionId: ASK.sessionId,
    provider: 'omp',
    accountHome: HOME,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder',
      workspaceKind: 'folder'
    }
  })
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore(),
    getConversation: () => agentSessionConversationView(record),
    getRecord: () => record,
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    recordWorkspacePath: async () => '/project',
    workspaceMayOverrideDefaultModel: async () => {
      await omp.folderSettings()
      return false
    },
    agentReadsProjectModelConfig,
    probes: { omp: probe }
  })
  onTestFinished(() => service.stop())
  return { omp, service }
}

it('does not count a listing whose refresh failed as the latest one', async () => {
  const { omp, service } = catalogService()
  expect(await freshCatalogListsModel(service, ASK)).toBe(true)

  // The config changed, and listing under it fails: the old rows are all that is left.
  omp.inputStamp = 'after'
  omp.listing = () => Promise.reject(new Error('omp exited while listing'))
  expect(await freshCatalogListsModel(service, ASK)).toBe(false)
  expect(service.peek(ASK.sessionId)?.discovered?.models.map((m) => m.id)).toEqual([ASK.model])
})

it('does not count an earlier listing when the refresh never checked the config in time', async () => {
  const { omp, service } = catalogService()
  expect(await freshCatalogListsModel(service, ASK)).toBe(true)

  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
  omp.inputStamp = 'after'
  omp.lookup = () => new Promise(() => {})
  const listed = freshCatalogListsModel(service, ASK)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await listed).toBe(false)
  // Nothing has marked the old listing doubtful yet.
  expect(service.peek(ASK.sessionId, true)).not.toBeNull()
})

it('counts a listing it joins, and a current one it need not repeat', async () => {
  const { omp, service } = catalogService()
  const probe = Promise.withResolvers<void>()
  omp.listing = () => probe.promise
  const picker = service.demand({ agent: ASK.agent, sessionId: ASK.sessionId })
  const joined = freshCatalogListsModel(service, ASK)
  await vi.waitFor(() => expect(omp.listings).toBe(1))
  probe.resolve()
  await picker
  expect(await joined).toBe(true)

  // Folder settings still loading say nothing about the listing.
  omp.folderSettings = () => new Promise(() => {})
  expect(await freshCatalogListsModel(service, ASK)).toBe(true)
  expect(omp.listings).toBe(1)
})
