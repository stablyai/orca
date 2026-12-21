import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createAgentModelCatalogObservationLedger } from './agent-model-catalog-observation-ledger'
import {
  AGENT_MODEL_CATALOG_OBSERVATION_BLOCK,
  createAgentModelCatalogObservationSequence
} from './agent-model-catalog-observation-sequence'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const SCOPE = 'codex-sequence'
const LEDGER = 'agent-model-catalog-observation-seq.json'
const listing: AgentModelCatalogSuccess = {
  origin: 'probe',
  models: [{ id: 'model-a', label: 'model-a', isDefault: true, efforts: [] }],
  complete: true
}

async function stateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-catalog-sequence-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** A run of Orca: a durable store over the directory. Not closing it stands for a crash. */
async function run(dir: string) {
  const persistence = createAgentModelCatalogFilePersistence(dir)
  onTestFinished(() => persistence.close())
  const store = new AgentModelCatalogStore({ durable: true })
  await store.attachPersistence(persistence)
  const observe = async (scope = SCOPE) => {
    store.relistScope(scope)
    await store.refresh(scope, 'codex', async () => listing)
    return store.observation(scope)?.observationSeq
  }
  return { store, observe, persistence }
}

it('a crash before the catalog is saved never lets the next run reuse a sequence', async () => {
  const dir = await stateDir()
  const crashed = await run(dir)
  const issued = [await crashed.observe(), await crashed.observe()]
  // The catalog row was never written (no flush), only the reservation.
  const next = await run(dir)
  expect(next.store.observation(SCOPE)).toBeNull()
  expect(await next.observe()).toBeGreaterThan(Math.max(...(issued as number[])))
})

it('a scope evicted from the saved catalog does not restart its sequence', async () => {
  const dir = await stateDir()
  const first = await run(dir)
  const before = await first.observe()
  for (let index = 0; index < 300; index += 1) {
    first.store.recordSuccess(`filler-${index}`, 'codex', listing, 'discovery')
  }
  await first.store.flushPersistence()
  const later = await run(dir)
  expect(later.store.observation(SCOPE)).toBeNull()
  expect(await later.observe()).toBeGreaterThan(before!)
})

it('rebuilding the catalog database keeps the reservation, which lives beside it', async () => {
  const dir = await stateDir()
  const first = await run(dir)
  const before = await first.observe()
  await first.persistence.close()
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(join(dir, `agent-model-catalog.db${suffix}`), { force: true })
  }
  const rebuilt = await run(dir)
  expect(await rebuilt.observe()).toBeGreaterThan(before!)
})

it('every scope draws from one counter, so evicted scopes keep nothing in memory', async () => {
  const dir = await stateDir()
  const { observe } = await run(dir)
  const a = await observe('scope-a')
  const b = await observe('scope-b')
  const again = await observe('scope-a')
  expect(b).toBeGreaterThan(a!)
  expect(again).toBeGreaterThan(b!)
})

it('an untrusted reservation stops issuing and is left for inspection', async () => {
  const dir = await stateDir()
  writeFileSync(join(dir, LEDGER), '{"reserved":"broken"}')
  const { store, observe } = await run(dir)
  await observe()
  // The listing is kept, but nothing claims to have observed it.
  expect(store.get(SCOPE)?.models.map((model) => model.id)).toEqual(['model-a'])
  expect(store.observation(SCOPE)?.observationSeq).toBeUndefined()
  expect(store.observation(SCOPE)?.confirmedAt).toBeUndefined()
  expect(readFileSync(join(dir, LEDGER), 'utf8')).toBe('{"reserved":"broken"}')
})

it('a durable store issues no sequence before its ledger is attached', async () => {
  const store = new AgentModelCatalogStore({ durable: true })
  await store.refresh(SCOPE, 'codex', async () => listing)
  expect(store.observation(SCOPE)?.observationSeq).toBeUndefined()
})

it('reservations are persisted before use and never overlap between runs', async () => {
  const dir = await stateDir()
  const ledger = () => createAgentModelCatalogObservationLedger(dir)
  const one = createAgentModelCatalogObservationSequence(true)
  one.attach(ledger())
  expect(one.next()).toBe(1)
  expect(existsSync(join(dir, LEDGER))).toBe(true)
  const two = createAgentModelCatalogObservationSequence(true)
  two.attach(ledger())
  const issuedByTwo = two.next()
  expect(issuedByTwo).toBe(AGENT_MODEL_CATALOG_OBSERVATION_BLOCK + 1)
  // The first run exhausting its block reserves past the second's, not over it.
  let last = 1
  for (let index = 1; index < AGENT_MODEL_CATALOG_OBSERVATION_BLOCK; index += 1) {
    last = one.next()!
  }
  expect(last).toBe(AGENT_MODEL_CATALOG_OBSERVATION_BLOCK)
  expect(one.next()).toBe(2 * AGENT_MODEL_CATALOG_OBSERVATION_BLOCK + 1)
})

it('a reservation that cannot be written issues nothing', () => {
  const sequence = createAgentModelCatalogObservationSequence(true)
  sequence.attach({ reserved: () => 0, reserve: () => null })
  expect(sequence.next()).toBeUndefined()
  const memory = createAgentModelCatalogObservationSequence(false)
  expect(memory.next(41)).toBe(42)
  expect(memory.next()).toBe(43)
})
