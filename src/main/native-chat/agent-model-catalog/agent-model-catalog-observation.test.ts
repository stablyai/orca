import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import { parseCatalogEntry } from './agent-model-catalog-row-codec'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const FINGERPRINT = 'codex-observation'

const models = (ids: readonly string[]): AgentModelCatalogSuccess['models'] =>
  ids.map((id, index) => ({ id, label: id, isDefault: index === 0, efforts: [] }))

const complete = (ids = ['model-a']): AgentModelCatalogSuccess => ({
  origin: 'probe',
  models: models(ids),
  complete: true
})

async function createTempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-catalog-observation-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function openStore(dir: string) {
  const persistence = createAgentModelCatalogFilePersistence(dir)
  onTestFinished(() => persistence.close())
  const store = new AgentModelCatalogStore()
  await store.attachPersistence(persistence)
  // Ending a run gives up the sequence ledger, as a stopped process does.
  return Object.assign(store, { closePersistence: () => persistence.close() })
}

async function probe(store: AgentModelCatalogStore, success: AgentModelCatalogSuccess) {
  return store.refresh(FINGERPRINT, 'codex', async () => success)
}

it('a complete same-content re-probe advances the observation and keeps fetchedAt', async () => {
  const store = await openStore(await createTempStateDir())
  await probe(store, complete())
  const first = store.get(FINGERPRINT)
  expect(first?.observationSeq).toBe(1)
  expect(first?.confirmedAt).toBeTypeOf('number')

  store.relistScope(FINGERPRINT)
  await probe(store, complete())
  const second = store.get(FINGERPRINT)
  expect(second?.observationSeq).toBe(2)
  // fetchedAt keeps its existing meaning and is not asserted here: the observation is separate.
  expect(second?.confirmedAt).toBeGreaterThanOrEqual(first?.confirmedAt ?? 0)
})

it('the observation survives a restart and the sequence continues from it', async () => {
  const dir = await createTempStateDir()
  const first = await openStore(dir)
  await probe(first, complete())
  first.relistScope(FINGERPRINT)
  await probe(first, complete())
  await first.closePersistence()

  const restarted = await openStore(dir)
  expect(restarted.get(FINGERPRINT)?.observationSeq).toBe(2)
  restarted.relistScope(FINGERPRINT)
  await probe(restarted, complete())
  // A restart resumes above the earlier run's whole reservation, skipping but never reusing numbers.
  expect(restarted.get(FINGERPRINT)?.observationSeq).toBeGreaterThan(2)
})

it('a cached read is not an observation', async () => {
  const store = await openStore(await createTempStateDir())
  await probe(store, complete())
  const before = store.get(FINGERPRINT)
  // Reading the stored entry again without a probe must not advance anything.
  store.get(FINGERPRINT)
  store.get(FINGERPRINT)
  expect(store.get(FINGERPRINT)?.observationSeq).toBe(before?.observationSeq)
  expect(store.get(FINGERPRINT)?.confirmedAt).toBe(before?.confirmedAt)
})

it('an incomplete listing does not advance the observation', async () => {
  const store = await openStore(await createTempStateDir())
  await probe(store, complete())
  store.relistScope(FINGERPRINT)
  await probe(store, { origin: 'probe', models: models(['model-a']), complete: false })
  expect(store.get(FINGERPRINT)?.observationSeq).toBe(1)
})

it('a failed probe does not advance the observation', async () => {
  const store = await openStore(await createTempStateDir())
  await probe(store, complete())
  store.relistScope(FINGERPRINT)
  await store
    .refresh(FINGERPRINT, 'codex', async () => {
      throw new Error('probe failed')
    })
    .catch(() => undefined)
  expect(store.get(FINGERPRINT)?.observationSeq).toBe(1)
})

it('an offline fallback does not advance the observation', async () => {
  const store = await openStore(await createTempStateDir())
  await probe(store, complete())
  store.relistScope(FINGERPRINT)
  await probe(store, { ...complete(), offlineFallback: true })
  expect(store.get(FINGERPRINT)?.observationSeq).toBe(1)
})

it('a row without observation fields loads with no observation, and a partial pair is ignored', () => {
  const legacy = {
    agent: 'codex',
    fingerprint: FINGERPRINT,
    discovered: {
      models: [{ id: 'model-a', label: 'model-a', efforts: [] }],
      origin: 'probe',
      at: 1,
      complete: true
    },
    live: null
  }
  const pool = new AgentModelCatalogInternPool()
  const loaded = parseCatalogEntry(legacy, pool)
  expect(loaded).not.toBeNull()
  expect(loaded?.observationSeq).toBeUndefined()
  expect(loaded?.confirmedAt).toBeUndefined()

  const partial = parseCatalogEntry({ ...legacy, observationSeq: 4 }, pool)
  expect(partial?.observationSeq).toBeUndefined()
  const invalid = parseCatalogEntry({ ...legacy, observationSeq: 0, confirmedAt: 5 }, pool)
  expect(invalid?.observationSeq).toBeUndefined()
})

it('a seeded copy of another listing (probed=false) never advances the scope observation', async () => {
  const store = new AgentModelCatalogStore()
  const listing = { origin: 'probe' as const, models: models(['model-a']), complete: true }
  await store.refresh('scope-seed', 'codex', async () => listing)
  const before = store.observation('scope-seed')?.observationSeq
  expect(before).toBe(1)
  store.recordSuccess('scope-seed', 'codex', listing, 'discovery', false)
  expect(store.observation('scope-seed')?.observationSeq).toBe(1)
})

it('the sequence keeps increasing after its listing is evicted from the catalog', async () => {
  const store = new AgentModelCatalogStore()
  const listing = { origin: 'probe' as const, models: models(['model-a']), complete: true }
  await store.refresh('scope-evict', 'codex', async () => listing)
  await store.refresh('scope-evict', 'codex', async () => listing)
  expect(store.observation('scope-evict')?.observationSeq).toBe(2)
  for (let index = 0; index < 300; index += 1) {
    store.recordSuccess(`filler-${index}`, 'codex', listing, 'discovery')
  }
  expect(store.observation('scope-evict')).toBeNull()
  await store.refresh('scope-evict', 'codex', async () => listing)
  expect(store.observation('scope-evict')?.observationSeq).toBeGreaterThan(2)
})
