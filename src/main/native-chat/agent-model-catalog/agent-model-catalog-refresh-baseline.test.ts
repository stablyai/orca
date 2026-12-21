import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionModelCatalogResult } from '../../../shared/agent-session/agent-session-wire'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'

const HOME = { variable: 'CODEX_HOME', path: '/account' }
const observationOf = (result: AgentSessionModelCatalogResult) =>
  'observation' in result ? result.observation : undefined
const listingOf = (complete: boolean): AgentModelCatalogSuccess => ({
  origin: 'probe',
  models: [{ id: 'model-a', label: 'model-a', isDefault: true, efforts: [] }],
  complete
})

function serviceOver(store: AgentModelCatalogStore, listing: () => AgentModelCatalogSuccess) {
  const probe: AgentModelCatalogProbe = Object.assign(async () => listing(), {
    resolve: async (_home: unknown, cwd: string) => ({
      identity: { command: 'codex', cwd },
      inputStamp: 'stamp-1',
      run: async () => listing()
    })
  })
  const record = agentSessionRecordFixture({
    sessionId: 'chat-1',
    provider: 'codex',
    accountHome: HOME,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'folder'
    }
  })
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => agentSessionConversationView(record),
    getRecord: (id) => (id === 'chat-1' ? record : undefined),
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    workspaceMayOverrideDefaultModel: async () => false,
    hasChatRecords: (candidate) => candidate === 'codex',
    probes: { codex: probe }
  })
  onTestFinished(() => service.stop())
  return service
}

async function durableStore(dir: string, now: () => number) {
  const persistence = createAgentModelCatalogFilePersistence(dir)
  onTestFinished(() => persistence.close())
  const store = new AgentModelCatalogStore({ now, durable: true })
  await store.attachPersistence(persistence)
  return Object.assign(store, { closePersistence: () => persistence.close() })
}

it('a restored observation is not a refresh, even when its scope was unbound and its clock is ahead', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-catalog-baseline-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const before = await durableStore(dir, () => 5_000)
  const first = observationOf(
    await serviceOver(before, () => listingOf(true)).read({
      agent: 'codex',
      waitForListing: true,
      relist: true,
      requestId: 'req-1'
    })
  )
  expect(first).toMatchObject({ refreshed: true })
  await before.closePersistence()

  // The next run's clock is behind the restored confirmedAt, and no scope is bound yet.
  const after = await durableStore(dir, () => 1_000)
  const restored = observationOf(
    await serviceOver(after, () => listingOf(false)).read({
      agent: 'codex',
      waitForListing: true,
      relist: true,
      requestId: 'req-2'
    })
  )
  expect(restored).toMatchObject({ observationSeq: first?.observationSeq, requestId: 'req-2' })
  expect(restored?.refreshed).toBeUndefined()
})

it('demandAndRead takes its baseline before the discovery it starts, so that discovery proves itself', async () => {
  const service = serviceOver(new AgentModelCatalogStore(), () => listingOf(true))
  await service.read({ agent: 'codex', waitForListing: true })
  const answer = await service.demandAndRead({ agent: 'codex', relist: true, requestId: 'req-d' })
  const settled = observationOf(answer)
  expect(settled).toMatchObject({ requestId: 'req-d', refreshed: true })
})
