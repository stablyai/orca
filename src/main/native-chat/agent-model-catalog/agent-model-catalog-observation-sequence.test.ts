import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { createAgentModelCatalogObservationLedger } from './agent-model-catalog-observation-ledger'
import {
  AGENT_MODEL_CATALOG_OBSERVATION_BLOCK,
  createAgentModelCatalogObservationSequence
} from './agent-model-catalog-observation-sequence'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const SCOPE = 'codex-sequence'
const LEDGER = 'agent-model-catalog-observation-seq.db'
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
  // A crashed run saves nothing more, and its ledger ownership ends with the process.
  const crash = () => persistence.observationLedger?.close?.()
  return { store, observe, persistence, crash }
}

it('a crash before the catalog is saved never lets the next run reuse a sequence', async () => {
  const dir = await stateDir()
  const crashed = await run(dir)
  const issued = [await crashed.observe(), await crashed.observe()]
  crashed.crash()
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
  await first.persistence.close()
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
  writeFileSync(join(dir, LEDGER), 'not a database')
  const { store, observe } = await run(dir)
  await observe()
  // The listing is kept, but nothing claims to have observed it.
  expect(store.get(SCOPE)?.models.map((model) => model.id)).toEqual(['model-a'])
  expect(store.observation(SCOPE)?.observationSeq).toBeUndefined()
  expect(store.observation(SCOPE)?.confirmedAt).toBeUndefined()
  expect(readFileSync(join(dir, LEDGER), 'utf8')).toBe('not a database')
})

it('a durable store issues no sequence before its ledger is attached', async () => {
  const store = new AgentModelCatalogStore({ durable: true })
  await store.refresh(SCOPE, 'codex', async () => listing)
  expect(store.observation(SCOPE)?.observationSeq).toBeUndefined()
})

it('only one owner issues from a ledger, and a later owner continues above every reservation', async () => {
  const dir = await stateDir()
  const ledger = () => createAgentModelCatalogObservationLedger(dir)
  const firstLedger = ledger()
  const one = createAgentModelCatalogObservationSequence(true)
  one.attach(firstLedger)
  expect(one.next()).toBe(1)
  expect(existsSync(join(dir, LEDGER))).toBe(true)

  // A second process on the same state directory cannot take the ledger while the first owns it.
  const rivalLedger = ledger()
  onTestFinished(() => rivalLedger.close())
  const rival = createAgentModelCatalogObservationSequence(true)
  rival.attach(rivalLedger)
  expect(rivalLedger.owns()).toBe(false)
  expect(rival.issued()).toBeUndefined()
  expect(rival.next()).toBeUndefined()

  let last = 1
  for (let index = 1; index <= AGENT_MODEL_CATALOG_OBSERVATION_BLOCK; index += 1) {
    last = one.next()!
  }
  expect(last).toBe(AGENT_MODEL_CATALOG_OBSERVATION_BLOCK + 1)
  firstLedger.close()
  expect(one.next()).toBeUndefined()

  const laterLedger = ledger()
  onTestFinished(() => laterLedger.close())
  const later = createAgentModelCatalogObservationSequence(true)
  later.attach(laterLedger)
  expect(later.next()).toBe(2 * AGENT_MODEL_CATALOG_OBSERVATION_BLOCK + 1)
})

it('a ledger that stops being owned stops issuing, even inside a reserved block', () => {
  let owned = true
  const sequence = createAgentModelCatalogObservationSequence(true)
  sequence.attach({
    owns: () => owned,
    reserved: () => 0,
    reserve: (from, size) => ({ start: from, limit: from + size - 1 })
  })
  expect(sequence.next()).toBe(1)
  owned = false
  expect(sequence.next()).toBeUndefined()
  expect(sequence.issued()).toBeUndefined()
})

it('a reservation that cannot be written issues nothing', () => {
  const sequence = createAgentModelCatalogObservationSequence(true)
  sequence.attach({ owns: () => true, reserved: () => 0, reserve: () => null })
  expect(sequence.next()).toBeUndefined()
  const memory = createAgentModelCatalogObservationSequence(false)
  expect(memory.next(41)).toBe(42)
  expect(memory.next()).toBe(43)
})

/** Another connection to the ledger file, as a second writer or a reader would hold one. */
function otherConnection(dir: string): SyncDatabase {
  const db = new SyncDatabase(join(dir, LEDGER), { timeout: 0 })
  onTestFinished(() => db.close())
  return db
}

function storedReservation(dir: string): number {
  const db = new SyncDatabase(join(dir, LEDGER), { readonly: true })
  try {
    return Number(db.prepare('SELECT reserved FROM ledger WHERE id = 1').get()?.reserved)
  } finally {
    db.close()
  }
}

it('a write lock held elsewhere refuses the reservation, and the next one continues correctly', async () => {
  const dir = await stateDir()
  const ledger = createAgentModelCatalogObservationLedger(dir)
  onTestFinished(() => ledger.close())
  expect(ledger.reserve(1, 4)).toEqual({ start: 1, limit: 4 })
  const writer = otherConnection(dir)
  writer.exec('BEGIN IMMEDIATE')
  expect(ledger.reserve(5, 4)).toBeNull()
  writer.exec('ROLLBACK')
  expect(storedReservation(dir)).toBe(4)
  expect(ledger.reserve(5, 4)).toEqual({ start: 5, limit: 8 })
})

it('a COMMIT that cannot complete issues nothing and leaves the stored reservation', async () => {
  const dir = await stateDir()
  const ledger = createAgentModelCatalogObservationLedger(dir)
  onTestFinished(() => ledger.close())
  expect(ledger.reserve(1, 4)).toEqual({ start: 1, limit: 4 })
  // A reader's shared lock lets BEGIN IMMEDIATE and the update through but blocks the commit.
  const reader = otherConnection(dir)
  reader.exec('BEGIN')
  reader.prepare('SELECT reserved FROM ledger').get()
  expect(ledger.reserve(5, 4)).toBeNull()
  reader.exec('COMMIT')
  expect(storedReservation(dir)).toBe(4)
  expect(ledger.reserve(5, 4)).toEqual({ start: 5, limit: 8 })
})

it('a lost ledger beside restored observations is not started again from zero', async () => {
  const dir = await stateDir()
  const first = await run(dir)
  const before = await first.observe()
  expect(before).toBeGreaterThan(0)
  await first.persistence.close()
  for (const suffix of ['', '-journal']) {
    rmSync(join(dir, `${LEDGER}${suffix}`), { force: true })
  }
  const later = await run(dir)
  expect(later.store.observation(SCOPE)?.observationSeq).toBe(before)
  await later.observe()
  // The restored number is kept, but no new one is issued from a ledger that cannot vouch for it.
  expect(later.store.observation(SCOPE)?.observationSeq).toBe(before)
  expect(later.store.issuedObservationSeq()).toBeUndefined()
  await later.persistence.close()
  // A subsequent restart must not silently recreate the lost ledger.
  const third = await run(dir)
  await third.observe()
  expect(third.store.issuedObservationSeq()).toBeUndefined()
  expect(existsSync(join(dir, LEDGER))).toBe(false)
})

it('migrates the legacy JSON high-water mark without deleting the original', async () => {
  const dir = await stateDir()
  const legacy = join(dir, 'agent-model-catalog-observation-seq.json')
  writeFileSync(legacy, JSON.stringify({ reserved: 2048 }))
  const ledger = createAgentModelCatalogObservationLedger(dir)
  onTestFinished(() => ledger.close())
  expect(ledger.reserved()).toBe(2048)
  expect(ledger.reserve(1, 1024)).toEqual({ start: 2049, limit: 3072 })
  expect(JSON.parse(readFileSync(legacy, 'utf8')).reserved).toBe(2048)
  ledger.close()
  const next = createAgentModelCatalogObservationLedger(dir)
  onTestFinished(() => next.close())
  expect(next.reserved()).toBe(3072)
})

it('never recreates a deleted reservation row', async () => {
  const dir = await stateDir()
  const ledger = createAgentModelCatalogObservationLedger(dir)
  expect(ledger.reserve(1, 4)).toEqual({ start: 1, limit: 4 })
  ledger.close()
  const db = new SyncDatabase(join(dir, LEDGER))
  db.exec('DELETE FROM ledger')
  db.close()
  const next = createAgentModelCatalogObservationLedger(dir)
  onTestFinished(() => next.close())
  expect(next.reserved()).toBeNull()
  expect(next.reserve(1, 4)).toBeNull()
})

it('refuses a corrupt legacy reservation', async () => {
  const dir = await stateDir()
  writeFileSync(join(dir, 'agent-model-catalog-observation-seq.json'), 'invalid')
  const ledger = createAgentModelCatalogObservationLedger(dir)
  onTestFinished(() => ledger.close())
  expect(ledger.reserved()).toBeNull()
  expect(ledger.reserve(1, 4)).toBeNull()
})
