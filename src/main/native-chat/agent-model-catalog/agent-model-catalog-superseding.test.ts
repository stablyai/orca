import { expect, it, onTestFinished, vi } from 'vitest'
import { agentModelCatalogFingerprint } from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const AGY_HOME = { variable: 'HOME', path: '/Users/tester' }
const listed = (ids: string[]): AgentModelCatalogSuccess => ({
  origin: 'probe',
  complete: true,
  models: ids.map((id, i) => ({ id, label: id, isDefault: i === 0, efforts: [] }))
})
const modelIds = (r: { origin: string; models?: readonly { id: string }[] }) =>
  r.origin !== 'unknown' && r.models?.map((m) => m.id)

const abortable = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> =>
  !signal
    ? promise
    : new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new Error('aborted'))
        if (signal.aborted) {
          onAbort()
        } else {
          signal.addEventListener('abort', onAbort, { once: true })
          promise.then(
            (v) => (signal.removeEventListener('abort', onAbort), resolve(v)),
            (e) => (signal.removeEventListener('abort', onAbort), reject(e))
          )
        }
      })

function createAgyFixture(opts?: {
  onResolveAccount?: (attempt: number) => Promise<typeof AGY_HOME>
  onProbe?: (attempt: number, signal?: AbortSignal) => Promise<AgentModelCatalogSuccess>
  workspaceMayOverrideDefaultModel?: () => Promise<boolean>
}) {
  const store = new AgentModelCatalogStore({ now: () => 10_000 })
  let resolves = 0
  let probes = 0
  let models = ['gemini-3.1-pro', 'gemini-3-flash']
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () =>
      opts?.onResolveAccount ? opts.onResolveAccount(++resolves) : AGY_HOME,
    workspaceMayOverrideDefaultModel: opts?.workspaceMayOverrideDefaultModel,
    probes: {
      antigravity: async (_h, o) =>
        opts?.onProbe ? opts.onProbe(++probes, o?.signal) : (++probes, listed(models))
    }
  })
  onTestFinished(() => service.stop())
  return { service, store, probeCount: () => probes, setModels: (n: string[]) => (models = n) }
}

function twoPhaseProbes() {
  const gates = [0, 1].map(() => Promise.withResolvers<AgentModelCatalogSuccess>())
  const started = [0, 1].map(() => Promise.withResolvers<void>())
  return {
    first: gates[0],
    second: gates[1],
    firstStarted: started[0],
    secondStarted: started[1],
    onProbe: (attempt: number, signal?: AbortSignal) => {
      started[attempt - 1].resolve()
      return abortable(gates[attempt - 1].promise, signal)
    }
  }
}

it('a single relist probes exactly once without self-invalidating', async () => {
  const fixture = createAgyFixture()
  const first = await fixture.service.read({ agent: 'antigravity', waitForListing: true })
  expect(modelIds(first)).toEqual(['gemini-3.1-pro', 'gemini-3-flash'])
  expect(fixture.probeCount()).toBe(1)
  fixture.setModels(['gemini-3.1-pro', 'gemini-3-flash', 'gemini-4-neon'])
  const relisted = await fixture.service.read({
    agent: 'antigravity',
    relist: true,
    waitForListing: true
  })
  expect(modelIds(relisted)).toEqual(['gemini-3.1-pro', 'gemini-3-flash', 'gemini-4-neon'])
  expect(fixture.probeCount()).toBe(2)
})

it('supersedes a retired first demandAndRead instead of settling unknown', async () => {
  const gate = Promise.withResolvers<AgentModelCatalogSuccess>()
  const started = Promise.withResolvers<void>()
  const fixture = createAgyFixture({
    onResolveAccount: async (attempt) => {
      if (attempt === 1) {
        await Promise.resolve()
        fixture.store.expireAgent('antigravity')
      }
      return AGY_HOME
    },
    onProbe: async (_a, signal) => (started.resolve(), abortable(gate.promise, signal))
  })
  const operation = fixture.service.captureRead({ agent: 'antigravity' })
  const demanded = await fixture.service.demandAndRead({
    agent: 'antigravity',
    operation,
    deadline: operation.deadline
  })
  expect(demanded.listingInProgress).toBe(true)
  await started.promise
  gate.resolve(listed(['gemini-4-neon', 'gemini-3-flash']))
  const followed = await fixture.service.read({ agent: 'antigravity', waitForListing: true })
  expect(modelIds(followed)).toEqual(['gemini-4-neon', 'gemini-3-flash'])
  expect(followed.listingInProgress).toBeUndefined()
  expect(fixture.probeCount()).toBe(1)
})

it('supersedes a fingerprint-invalidated waiting read even while projection is still pending', async () => {
  const projecting = Promise.withResolvers<boolean>()
  const probes = twoPhaseProbes()
  const fixture = createAgyFixture({
    workspaceMayOverrideDefaultModel: () => projecting.promise,
    onProbe: probes.onProbe
  })
  const scope = { agent: 'antigravity', workspacePath: '/workspace/demo', waitForListing: true }
  const operation = fixture.service.captureRead(scope)
  const waiting = fixture.service.read({ ...scope, operation, deadline: operation.deadline })
  await probes.firstStarted.promise
  const fp = agentModelCatalogFingerprint({
    agent: 'antigravity',
    accountHome: AGY_HOME,
    wslDistro: null
  })
  fixture.store.forgetSeenRows([fp], fixture.store.runningListings())
  await probes.secondStarted.promise
  probes.second.resolve(listed(['gemini-4-neon']))
  projecting.resolve(false)
  const result = await waiting
  expect(modelIds(result)).toEqual(['gemini-4-neon'])
  expect(result.listingInProgress).toBeUndefined()
  expect(fixture.probeCount()).toBe(2)
})

it('preserves listingInProgress and waitExpired when superseded right at the deadline', async () => {
  const probes = twoPhaseProbes()
  const fixture = createAgyFixture({ onProbe: probes.onProbe })
  let now = 50_000
  const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => nowSpy.mockRestore())
  const deadline = now + 5_000
  const waiting = fixture.service.read({ agent: 'antigravity', waitForListing: true, deadline })
  await probes.firstStarted.promise
  now = deadline
  fixture.store.expireAgent('antigravity')
  const result = await waiting
  expect([result.listingInProgress, result.waitExpired]).toEqual([true, true])
  await probes.secondStarted.promise
  probes.second.resolve(listed(['gemini-4-neon']))
  const followed = await fixture.service.read({ agent: 'antigravity', waitForListing: true })
  expect(modelIds(followed)).toEqual(['gemini-4-neon'])
})
