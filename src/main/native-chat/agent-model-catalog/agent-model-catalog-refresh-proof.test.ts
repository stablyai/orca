import { expect, it, onTestFinished } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionModelCatalogResult } from '../../../shared/agent-session/agent-session-wire'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'

const HOME = { variable: 'CODEX_HOME', path: '/account' }

// The observation rides the answer variants that carry a listing; an unknown answer has none.
const observationOf = (result: AgentSessionModelCatalogResult) =>
  'observation' in result ? result.observation : undefined

const models = (ids: readonly string[]): AgentModelCatalogSuccess['models'] =>
  ids.map((id, index) => ({ id, label: id, isDefault: index === 0, efforts: [] }))

const complete = (ids: readonly string[]): AgentModelCatalogSuccess => ({
  origin: 'probe',
  models: models(ids),
  complete: true
})

// A codex harness whose listing is controlled per test; the probe is independent, so complete is honoured.
function createCodexHarness(
  listing: () => AgentModelCatalogSuccess,
  home: () => typeof HOME = () => HOME
) {
  const store = new AgentModelCatalogStore()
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
    getRecord: (id): AgentSessionRecord | undefined => (id === 'chat-1' ? record : undefined),
    drivesRecord: () => true,
    resolveAccountHome: async () => home(),
    workspaceMayOverrideDefaultModel: async () => false,
    hasChatRecords: (candidate) => candidate === 'codex',
    probes: { codex: probe }
  })
  onTestFinished(() => service.stop())
  return { store, service }
}

it('a relist read proves its refresh with the echoed requestId and an advanced observationSeq', async () => {
  const { service } = createCodexHarness(() => complete(['model-a']))
  const first = observationOf(
    await service.read({ agent: 'codex', waitForListing: true, relist: true, requestId: 'req-1' })
  )
  expect(first).toMatchObject({ requestId: 'req-1', refreshed: true, observationSeq: 1 })

  const second = observationOf(
    await service.read({ agent: 'codex', waitForListing: true, relist: true, requestId: 'req-2' })
  )
  expect(second).toMatchObject({ requestId: 'req-2', refreshed: true, observationSeq: 2 })
  expect(second?.scope).toBe(first?.scope)
})

it('a cache-only read reports the observation without claiming a refresh', async () => {
  const { service } = createCodexHarness(() => complete(['model-a']))
  await service.read({ agent: 'codex', waitForListing: true, relist: true, requestId: 'req-1' })
  const cached = observationOf(await service.read({ agent: 'codex', waitForListing: true }))
  expect(cached).toBeDefined()
  expect(cached?.refreshed).toBeUndefined()
  expect(cached?.requestId).toBeUndefined()
})

it('an incomplete relist with no confirmed observation reports no observation, so nothing is proven', async () => {
  const { service } = createCodexHarness(() => ({ ...complete(['model-a']), complete: false }))
  const read = await service.read({
    agent: 'codex',
    waitForListing: true,
    relist: true,
    requestId: 'req-x'
  })
  expect(observationOf(read)).toBeUndefined()
})

it('an incomplete relist after a confirmed listing keeps the old observation without refreshed', async () => {
  let listing: AgentModelCatalogSuccess = complete(['model-a'])
  const { service } = createCodexHarness(() => listing)
  await service.read({ agent: 'codex', waitForListing: true, relist: true, requestId: 'req-1' })
  listing = { ...complete(['model-a']), complete: false }
  const read = observationOf(
    await service.read({ agent: 'codex', waitForListing: true, relist: true, requestId: 'req-2' })
  )
  expect(read).toMatchObject({ observationSeq: 1 })
  expect(read?.refreshed).toBeUndefined()
  expect(read?.requestId).toBe('req-2')
})

it('overlapping relists never make observationSeq regress; coalesced reads share one observation', async () => {
  const { service } = createCodexHarness(() => complete(['model-a']))
  const reads = await Promise.all(
    ['req-a', 'req-b', 'req-c'].map((requestId) =>
      service.read({ agent: 'codex', waitForListing: true, relist: true, requestId })
    )
  )
  const seqs = reads.map((read) => observationOf(read)?.observationSeq ?? 0)
  for (let i = 1; i < seqs.length; i += 1) {
    expect(seqs[i]).toBeGreaterThanOrEqual(seqs[i - 1] ?? 0)
  }
  expect(Math.min(...seqs)).toBeGreaterThanOrEqual(1)
})

it('a scope that changes during a relist does not prove that request; a new request on the new scope does', async () => {
  const other = { variable: 'CODEX_HOME', path: '/other-account' }
  let home = other
  const { service } = createCodexHarness(
    () => complete(['model-a']),
    () => home
  )
  const relist = async (requestId: string) =>
    observationOf(
      await service.read({ agent: 'codex', waitForListing: true, relist: true, requestId })
    )
  // The other account's scope is observed further ahead than the one the request starts on.
  for (const requestId of ['req-o1', 'req-o2', 'req-o3']) {
    await relist(requestId)
  }
  home = HOME
  await relist('req-a1')
  const start = await relist('req-a2')
  expect(start).toMatchObject({ requestId: 'req-a2', refreshed: true })

  // The account moves while req-1 is in flight; its listing lands on a scope with a higher sequence.
  home = other
  const changed = await relist('req-1')
  expect(changed?.scope).not.toBe(start?.scope)
  expect(changed?.observationSeq).toBeGreaterThan(start?.observationSeq ?? Infinity)
  expect(changed?.requestId).toBe('req-1')
  expect(changed?.refreshed).toBeUndefined()

  const next = await relist('req-2')
  expect(next).toMatchObject({ scope: changed?.scope, requestId: 'req-2', refreshed: true })
})
