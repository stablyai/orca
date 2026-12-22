import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { prepareBotAgentSetupUpdate } from '../../bots/bot-agent-setup-validation'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AgentModelCatalogReadParams } from './agent-model-catalog-service-contract'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from './agent-model-catalog-unavailable'

vi.mock('../../bots/bot-home', () => ({ botHomeFolder: () => '/tmp' }))

const OLD = 15 * 60_000

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

async function listedCatalog(agent: 'claude' | 'codex') {
  let runs = 0
  const listing = (...ids: string[]): AgentModelCatalogSuccess => ({
    origin: 'probe',
    complete: true,
    configured: { model: 'model-b' },
    models: ids.map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
  })
  type Run = NonNullable<Awaited<ReturnType<NonNullable<AgentModelCatalogProbe['resolve']>>>>['run']
  let run: Run = async () => listing('model-a', 'model-b')
  const probe: AgentModelCatalogProbe = Object.assign(async () => listing(), {
    resolve: async (_home: unknown, cwd: string) => ({
      identity: { command: agent, cwd },
      inputStamp: 'stamp',
      run: ((...args) => {
        runs += 1
        return run(...args)
      }) satisfies Run
    })
  })
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore(),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'CODEX_HOME', path: '/account' }),
    workspaceMayOverrideDefaultModel: async () => false,
    probes: { [agent]: probe }
  })
  onTestFinished(() => void service.stop())
  const scope = { agent, workspacePath: '/tmp', progress: false }
  const shown = async (params: Partial<AgentModelCatalogReadParams> = {}) => {
    const answer = await service.read({ ...scope, waitForListing: true, ...params })
    return answer.origin === 'unknown'
      ? 'unknown'
      : answer.models.map((model) => `${model.id}${model.isDefault ? '*' : ''}`).join(' ')
  }
  expect(await shown()).toBe('model-a model-b*')
  return {
    service,
    scope,
    shown,
    openPicker: () => shown({ refreshOld: true }),
    strict: () => shown({ savedOnly: true, verifiedOnly: true }),
    listing,
    runs: () => runs,
    nextRun: (next: Run) => (run = next)
  }
}

const saveBotModel = (service: Awaited<ReturnType<typeof listedCatalog>>['service']) => {
  const bot = { id: 'bot', agent: 'claude', folder: 'seed', launch: { model: 'model-a' } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a model save reads only these members.
  const runtime = {
    bots: { list: () => [bot] },
    requireStore: () => ({ getSettings: () => ({}) }),
    structuredAgentModelCatalog: async () => service
  } as unknown as OrcaRuntimeService
  return prepareBotAgentSetupUpdate(runtime, 'bot', { launch: { model: 'model-b' } })
}

const settledNow = async (work: Promise<unknown>): Promise<boolean> => {
  let settled = false
  void work.then(() => (settled = true))
  await vi.advanceTimersByTimeAsync(1)
  return settled
}

it('saves a bot model at once with an old Claude list, also while a picker re-lists it', async () => {
  const { service, nextRun, openPicker, runs } = await listedCatalog('claude')
  await vi.advanceTimersByTimeAsync(OLD)
  nextRun(() => new Promise(() => {}))
  expect(await settledNow(saveBotModel(service))).toBe(true)
  expect(runs()).toBe(1)

  expect(await settledNow(openPicker())).toBe(false)
  expect(runs()).toBe(2)
  expect(await settledNow(saveBotModel(service))).toBe(true)
})

it('gives the phone its rows as a finished list, also while a picker re-lists', async () => {
  const { service, scope, nextRun, openPicker } = await listedCatalog('claude')
  await vi.advanceTimersByTimeAsync(OLD)
  nextRun(() => new Promise(() => {}))
  const phoneRead = async () => {
    const answer = await service.demandAndRead(scope)
    return [answer.origin, answer.listingInProgress]
  }
  expect(await phoneRead()).toEqual(['probe', undefined])
  void openPicker()
  await vi.advanceTimersByTimeAsync(1)
  expect(await phoneRead()).toEqual(['probe', undefined])
})

it('names no default from an old Codex list, and a picker opening does not re-list it', async () => {
  const { shown, strict, openPicker, runs, nextRun } = await listedCatalog('codex')
  await vi.advanceTimersByTimeAsync(OLD)
  expect(await shown({ savedOnly: true })).toBe('model-a model-b')
  expect(await strict()).toBe('unknown')
  nextRun(() => new Promise(() => {}))
  const opened = openPicker()
  await vi.advanceTimersByTimeAsync(30_000)
  // Codex's own expiry listing, as any read of an old Codex list starts.
  expect(await opened).toBe('model-a model-b')
  expect(runs()).toBe(2)
})

it('swaps an old Claude list only when the new one lands, once for ten picker openings', async () => {
  const { shown, strict, openPicker, runs, nextRun, listing } = await listedCatalog('claude')
  await vi.advanceTimersByTimeAsync(OLD - 1)
  await openPicker()
  expect(runs()).toBe(1)

  await vi.advanceTimersByTimeAsync(1)
  const landed = Promise.withResolvers<AgentModelCatalogSuccess>()
  nextRun(() => landed.promise)
  const opened = Array.from({ length: 10 }, openPicker)
  await vi.advanceTimersByTimeAsync(1)
  expect([await shown(), await strict()]).toEqual(['model-a model-b*', 'model-a model-b*'])

  landed.resolve(listing('model-a', 'model-b', 'model-c'))
  expect(new Set(await Promise.all(opened))).toEqual(new Set(['model-a model-b* model-c']))
  expect(await strict()).toBe('model-a model-b* model-c')
  expect(runs()).toBe(2)
})

it.each<[string, (partial: () => void) => Promise<never>]>([
  ['fails', () => Promise.reject(new Error('offline'))],
  ['fails after partial output', async (partial) => (partial(), Promise.reject(new Error('exit')))],
  [
    'is signed out',
    () => Promise.reject(new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' }))
  ],
  ['hangs', () => new Promise(() => {})]
])('keeps the old Claude list and its default when the re-list %s', async (_how, outcome) => {
  const { shown, strict, openPicker, runs, nextRun, listing } = await listedCatalog('claude')
  await vi.advanceTimersByTimeAsync(OLD)
  nextRun((_signal, _operation, _models, publish) =>
    outcome(() => publish?.({ ...listing('model-a'), complete: false }, true))
  )
  const opened = openPicker()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await opened).toBe('model-a model-b*')
  expect([await shown(), await strict()]).toEqual(['model-a model-b*', 'model-a model-b*'])

  await vi.advanceTimersByTimeAsync(OLD - 30_001)
  await openPicker()
  expect(runs()).toBe(2)

  await vi.advanceTimersByTimeAsync(1)
  nextRun(async () => listing('model-a', 'model-b', 'model-c'))
  expect(await openPicker()).toBe('model-a model-b* model-c')
})

it('lists nothing while idle, and never for a read no picker opened', async () => {
  const { shown, openPicker, runs } = await listedCatalog('claude')
  await vi.advanceTimersByTimeAsync(5 * 60 * 60_000)
  expect(runs()).toBe(1)
  expect(await shown()).toBe('model-a model-b*')
  expect(runs()).toBe(1)
  await openPicker()
  expect(runs()).toBe(2)
})
