import { expect, it, onTestFinished, vi } from 'vitest'
import { agentModelCatalogFingerprint } from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const AGY = 'antigravity'
const HOME = { variable: 'HOME', path: '/Users/tester' }
const listed = (ids: string[]): AgentModelCatalogSuccess => ({
  origin: 'probe',
  complete: true,
  models: ids.map((id, i) => ({ id, label: id, isDefault: i === 0, efforts: [] }))
})
const modelIds = (r: { origin: string; models?: readonly { id: string }[] }) =>
  r.origin !== 'unknown' && r.models?.map((m) => m.id)
const abortable = <T>(p: Promise<T>, signal?: AbortSignal): Promise<T> =>
  !signal
    ? p
    : Promise.race([
        p,
        new Promise<never>((_, reject) => {
          const fail = () => reject(new Error('aborted'))
          if (signal.aborted) {
            fail()
          } else {
            signal.addEventListener('abort', fail, { once: true })
          }
        })
      ])
function createAgyFixture(opts?: {
  onResolveAccount?: (attempt: number) => Promise<typeof HOME>
  onProbe?: (attempt: number, signal?: AbortSignal) => Promise<AgentModelCatalogSuccess>
  workspaceMayOverrideDefaultModel?: () => Promise<boolean>
}) {
  const store = new AgentModelCatalogStore({ now: () => 10_000 })
  let resolves = 0
  let probes = 0
  let models = ['g-pro', 'g-flash']
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () =>
      opts?.onResolveAccount ? opts.onResolveAccount(++resolves) : HOME,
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
    gates,
    started,
    onProbe: (n: number, s?: AbortSignal) => (
      started[n - 1].resolve(),
      abortable(gates[n - 1].promise, s)
    )
  }
}
it('a single relist probes once without self-invalidating', async () => {
  const f = createAgyFixture()
  expect(modelIds(await f.service.read({ agent: AGY, waitForListing: true }))).toEqual([
    'g-pro',
    'g-flash'
  ])
  f.setModels(['g-pro', 'g-flash', 'g-neon'])
  expect([
    modelIds(await f.service.read({ agent: AGY, relist: true, waitForListing: true })),
    f.probeCount()
  ]).toEqual([['g-pro', 'g-flash', 'g-neon'], 2])
})
it('supersedes a retired first demandAndRead instead of settling unknown', async () => {
  const gate = Promise.withResolvers<AgentModelCatalogSuccess>()
  const started = Promise.withResolvers<void>()
  const f = createAgyFixture({
    onResolveAccount: async (n) => {
      if (n === 1) {
        await Promise.resolve()
        f.store.expireAgent(AGY)
      }
      return HOME
    },
    onProbe: async (_a, s) => (started.resolve(), abortable(gate.promise, s))
  })
  const op = f.service.captureRead({ agent: AGY })
  expect(
    (await f.service.demandAndRead({ agent: AGY, operation: op, deadline: op.deadline }))
      .listingInProgress
  ).toBe(true)
  await started.promise
  gate.resolve(listed(['g-neon', 'g-flash']))
  const res = await f.service.read({ agent: AGY, waitForListing: true })
  expect([modelIds(res), res.listingInProgress, f.probeCount()]).toEqual([
    ['g-neon', 'g-flash'],
    undefined,
    1
  ])
})
it('supersedes a fingerprint-invalidated waiting read while projection is pending', async () => {
  const projecting = Promise.withResolvers<boolean>()
  const p = twoPhaseProbes()
  const f = createAgyFixture({
    workspaceMayOverrideDefaultModel: () => projecting.promise,
    onProbe: p.onProbe
  })
  const scope = { agent: AGY, workspacePath: '/ws', waitForListing: true }
  const op = f.service.captureRead(scope)
  const waiting = f.service.read({ ...scope, operation: op, deadline: op.deadline })
  await p.started[0].promise
  f.store.forgetSeenRows(
    [agentModelCatalogFingerprint({ agent: AGY, accountHome: HOME, wslDistro: null })],
    f.store.runningListings()
  )
  await p.started[1].promise
  p.gates[1].resolve(listed(['g-neon']))
  projecting.resolve(false)
  const res = await waiting
  expect([modelIds(res), res.listingInProgress, f.probeCount()]).toEqual([['g-neon'], undefined, 2])
})
it('preserves listingInProgress and waitExpired when superseded at the deadline', async () => {
  const p = twoPhaseProbes()
  const f = createAgyFixture({ onProbe: p.onProbe })
  let now = 50_000
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => spy.mockRestore())
  const deadline = now + 5_000
  const waiting = f.service.read({ agent: AGY, waitForListing: true, deadline })
  await p.started[0].promise
  now = deadline
  f.store.expireAgent(AGY)
  const result = await waiting
  expect([result.listingInProgress, result.waitExpired]).toEqual([true, true])
  await p.started[1].promise
  p.gates[1].resolve(listed(['g-neon']))
  expect(modelIds(await f.service.read({ agent: AGY, waitForListing: true }))).toEqual(['g-neon'])
})
it('carries unconsumed relist intent across supersession during account resolution', async () => {
  let failFirst = true
  const f = createAgyFixture({
    onResolveAccount: async (n) => {
      if (n === 2) {
        await Promise.resolve()
        f.service.retireContext()
      }
      return HOME
    },
    onProbe: async () => {
      if (failFirst) {
        failFirst = false
        throw new Error('probe failed')
      }
      return listed(['g-neon'])
    }
  })
  const failed = await f.service.read({ agent: AGY, waitForListing: true })
  expect([failed.origin, f.probeCount()]).toEqual(['unknown', 1])
  const retried = await f.service.read({ agent: AGY, relist: true, waitForListing: true })
  expect([modelIds(retried), f.probeCount()]).toEqual([['g-neon'], 2])
})
