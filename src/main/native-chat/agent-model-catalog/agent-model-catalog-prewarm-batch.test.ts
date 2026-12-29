import { expect, it, onTestFinished, vi } from 'vitest'
import { agentModelCatalogFingerprint } from './agent-model-catalog-fingerprint'
import { AGENT_MODEL_CATALOG_FAILURE_TTL_MS } from './agent-model-catalog-failures'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore, type AgentModelCatalogProbe } from './agent-model-catalog-store'
import type { AgentModelCatalogSuccess } from './agent-model-catalog-entry'
import { AgentModelCatalogUnavailableError } from './agent-model-catalog-unavailable'

const HOME = { variable: 'CODEX_HOME', path: '/account' }
const now = () => 1_000

const success = (agent: string): AgentModelCatalogSuccess => ({
  origin: 'probe',
  complete: true,
  models: [{ id: `${agent}-model`, label: `${agent}-model`, isDefault: true, efforts: [] }]
})

function deferred<T>() {
  return Promise.withResolvers<T>()
}

function flushTasks(): Promise<void> {
  return new Promise((resolve) => {
    let turns = 6
    const next = (): void => {
      if (--turns <= 0) {
        resolve()
        return
      }
      setTimeout(next, 0)
    }
    setTimeout(next, 0)
  })
}

function createHarness(agents: readonly string[]) {
  const store = new AgentModelCatalogStore({ now })
  const gates = new Map<string, PromiseWithResolvers<AgentModelCatalogSuccess>>()
  const emptyRuns: string[] = []
  let emptyList = false
  let missingCli = false
  const started: string[] = []
  const probes: Record<string, AgentModelCatalogProbe> = {}
  for (const agent of agents) {
    const probe: AgentModelCatalogProbe = async () => {
      started.push(agent)
      if (emptyList) {
        emptyRuns.push(agent)
        return { origin: 'probe', complete: true, models: [] }
      }
      if (missingCli) {
        throw new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
      }
      const gate = deferred<AgentModelCatalogSuccess>()
      gates.set(agent, gate)
      return gate.promise
    }
    probes[agent] = probe
  }
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    workspaceMayOverrideDefaultModel: async () => false,
    probes
  })
  onTestFinished(() => service.stop())
  onTestFinished(() => {
    for (const [agent, gate] of gates) {
      gate.resolve(success(agent))
    }
  })
  const fingerprint = (agent: string) =>
    agentModelCatalogFingerprint({ agent, accountHome: HOME, wslDistro: null })
  const seedStale = (agent: string) => {
    const key = fingerprint(agent)
    store.recordSuccess(key, agent, success(agent), 'discovery')
    store.observeInputs(key, 'stamp-v1')
    return key
  }
  return {
    store,
    service,
    started,
    gates,
    fingerprint,
    seedStale,
    setEmptyList: () => {
      emptyList = true
    },
    emptyRuns,
    setMissingCli: () => {
      missingCli = true
    }
  }
}

it('prewarm lists stale catalogs one at a time and waits for each listing to settle', async () => {
  const agents = ['opencode', 'cursor', 'grok'] as const
  const harness = createHarness(agents)
  for (const agent of agents) {
    harness.seedStale(agent)
  }

  const warming = harness.service.prewarm()
  await flushTasks()

  // A stale persisted entry must not let the bounded prewarm loop move on before its listing settles.
  expect(harness.started).toEqual([agents[0]])
  expect(harness.store.runningListings().size).toBe(1)

  harness.gates.get(agents[0])!.resolve(success(agents[0]))
  await vi.waitFor(() => expect(harness.started).toEqual([agents[0], agents[1]]))
  expect(harness.store.runningListings().size).toBe(1)
  expect(harness.store.get(harness.fingerprint(agents[0]))?.models.map((m) => m.id)).toEqual([
    `${agents[0]}-model`
  ])

  harness.gates.get(agents[1])!.resolve(success(agents[1]))
  await vi.waitFor(() => expect(harness.started).toEqual([...agents]))
  harness.gates.get(agents[2])!.resolve(success(agents[2]))
  await warming

  expect(harness.store.get(harness.fingerprint(agents[2]))?.models.map((m) => m.id)).toEqual([
    `${agents[2]}-model`
  ])
})

it('an empty successful listing backs off exponentially instead of re-probing on every read', async () => {
  const harness = createHarness(['opencode'])
  harness.setEmptyList()

  const first = await harness.service.read({ agent: 'opencode', waitForListing: true })
  expect(first.origin).toBe('unknown')
  expect(harness.emptyRuns).toEqual(['opencode'])
  expect(harness.store.probeDue(harness.fingerprint('opencode'))).toBe(false)

  const held = await harness.service.read({ agent: 'opencode', waitForListing: true })
  expect(held.origin).toBe('unknown')
  expect(harness.emptyRuns).toEqual(['opencode'])

  // The first empty answer holds for one base TTL; a second empty answer doubles the hold.
  const clock = { now: 1_000 }
  const store = new AgentModelCatalogStore({ now: () => clock.now })
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    workspaceMayOverrideDefaultModel: async () => false,
    probes: {
      opencode: async () => ({ origin: 'probe', complete: true, models: [] })
    }
  })
  onTestFinished(() => service.stop())
  const key = agentModelCatalogFingerprint({
    agent: 'opencode',
    accountHome: HOME,
    wslDistro: null
  })
  await service.read({ agent: 'opencode', waitForListing: true })
  clock.now += AGENT_MODEL_CATALOG_FAILURE_TTL_MS - 1
  expect(store.probeDue(key)).toBe(false)
  clock.now += 1
  expect(store.probeDue(key)).toBe(true)
  await service.read({ agent: 'opencode', waitForListing: true })
  clock.now += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
  expect(store.probeDue(key)).toBe(false)
  clock.now += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
  expect(store.probeDue(key)).toBe(true)
})

it('an uninstalled CLI failure holds without re-probing until its TTL expires', async () => {
  const clock = { now: 1_000 }
  const store = new AgentModelCatalogStore({ now: () => clock.now })
  const runs: string[] = []
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    workspaceMayOverrideDefaultModel: async () => false,
    probes: {
      opencode: async () => {
        runs.push('opencode')
        throw new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
      }
    }
  })
  onTestFinished(() => service.stop())
  const key = agentModelCatalogFingerprint({
    agent: 'opencode',
    accountHome: HOME,
    wslDistro: null
  })

  const first = await service.read({ agent: 'opencode', waitForListing: true })
  expect(first.unavailable).toEqual({ reason: 'cliMissing' })
  expect(runs).toEqual(['opencode'])
  expect(store.probeDue(key)).toBe(false)

  const held = await service.read({ agent: 'opencode', waitForListing: true })
  expect(held.unavailable).toEqual({ reason: 'cliMissing' })
  expect(runs).toEqual(['opencode'])

  clock.now += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
  expect(store.probeDue(key)).toBe(true)
  await service.read({ agent: 'opencode', waitForListing: true })
  clock.now += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
  expect(store.probeDue(key)).toBe(false)
  clock.now += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
  expect(store.probeDue(key)).toBe(true)
})
