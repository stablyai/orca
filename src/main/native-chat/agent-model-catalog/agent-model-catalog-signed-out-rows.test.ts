import { expect, it } from 'vitest'
import { finishedListingIds } from '../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { agentModelCatalogResultFromEntry } from './agent-model-catalog-entry'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import { catalogRow, parseCatalogEntry } from './agent-model-catalog-row-codec'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const MINUTE = 60_000
const row = (id: string, resolvedModel?: string) => ({
  id,
  label: `${id} ${resolvedModel ?? ''}`.trim(),
  isDefault: false,
  efforts: [],
  ...(resolvedModel ? { resolvedModel } : {})
})
const signedIn: AgentModelCatalogSuccess = {
  origin: 'probe',
  complete: true,
  setup: { command: 'claude', env: 'gateway', login: 'a' },
  models: [row('opus', 'claude-opus-5-5'), row('gateway-model')],
  configured: { model: 'gateway-model' }
}
const signedOut = (...models: AgentModelCatalogSuccess['models']): AgentModelCatalogSuccess => ({
  ...signedIn,
  models,
  configured: { model: models[0].id },
  unavailable: { reason: 'notSignedIn', account: 'system' }
})
const partial: AgentModelCatalogSuccess = {
  ...signedIn,
  models: [row('opus')],
  complete: false,
  accountKnown: true
}

/** A store whose saves are read back through the row codec, as a restart does. */
async function createStore(rows = new Map<string, string>()) {
  const clock = { now: 1_000_000 }
  const store = new AgentModelCatalogStore({ now: () => clock.now })
  const pool = new AgentModelCatalogInternPool()
  await store.attachPersistence({
    load: async () => [...rows.values()].map((json) => parseCatalogEntry(JSON.parse(json), pool)!),
    save: (snapshot) =>
      snapshot().forEach((entry) => rows.set(entry.agent, catalogRow(entry).json)),
    flush: async () => {}
  })
  const check = (success: AgentModelCatalogSuccess, agent = 'claude') =>
    store.refresh('exact', agent, async () => success)
  const ids = () =>
    store.get('exact')?.models.map((model) => `${model.id}${model.isDefault ? '*' : ''}`)
  return { store, clock, check, ids, rows }
}

it('stays the size of two lists over 1,000 different signed-out replies', async () => {
  const { check, ids, rows, clock } = await createStore()
  await check(signedIn)
  await check(signedOut(row('new-0')))
  const size = rows.get('claude')!.length
  for (let index = 1; index <= 1_000; index += 1) {
    clock.now += MINUTE
    await check(signedOut(row(`new-${index}`)))
  }
  expect(ids()).toEqual(['opus', 'gateway-model*', 'new-1000'])
  expect(rows.get('claude')!.length).toBeLessThan(size + 20)
})

it('lists only the latest reply of a Claude that never looks signed in', async () => {
  const { check, ids } = await createStore()
  await check(signedOut(row('first')))
  await check(signedOut(row('second'), row('third')))
  expect(ids()).toEqual(['second*', 'third'])
})

it('takes the newest details of a model in both lists and keeps the default', async () => {
  const { store, check, ids } = await createStore()
  await check(signedIn)
  await check(signedOut(row('opus', 'claude-opus-5-6'), row('claude-opus-5-6')))
  expect(ids()).toEqual(['opus', 'gateway-model*', 'claude-opus-5-6'])
  expect(store.get('exact')?.models[0]).toMatchObject({
    label: 'opus claude-opus-5-6',
    resolvedModel: 'claude-opus-5-6'
  })

  // With no configured model, the default is the one Claude marked while signed in.
  const marked = [row('opus'), { ...row('gateway-model'), isDefault: true }]
  await check({ ...signedIn, models: marked, configured: {} })
  await check(signedOut({ ...row('opus'), isDefault: true }))
  expect(ids()).toEqual(['opus', 'gateway-model*'])
})

it('never reports a remembered model as verified, also after a restart', async () => {
  const first = await createStore()
  await first.check(signedIn)
  await first.check(signedOut(row('opus')))
  const restarted = await createStore(first.rows)
  for (const { store } of [first, restarted]) {
    const entry = store.get('exact')!
    expect(store.verified(entry)).toBe(false)
    expect(finishedListingIds(agentModelCatalogResultFromEntry(entry, false, false))).toEqual([
      'opus'
    ])
  }
  await restarted.check(signedOut(row('new')))
  expect(restarted.ids()).toEqual(['opus', 'gateway-model*', 'new'])
  await restarted.check({ ...signedIn, models: [row('only')], configured: {} })
  expect(restarted.ids()).toEqual(['only'])
})

it('drops the earlier account on an account switch, also when Orca restarts before the next check', async () => {
  const switched = await createStore()
  await switched.check(signedIn)
  switched.store.expireScopes('claude')
  await switched.check(signedOut(row('new')))
  expect(switched.ids()).toEqual(['new*'])

  const first = await createStore()
  await first.check(signedIn)
  const restarted = await createStore(first.rows)
  await restarted.check({ ...signedOut(row('new')), setup: { ...signedIn.setup, login: 'b' } })
  expect(restarted.ids()).toEqual(['new*'])
})

it('saves what to remember even when the same list comes back after an account switch', async () => {
  const { store, check, rows } = await createStore()
  await check(signedIn)
  store.expireScopes('claude')
  await check({ ...signedIn, setup: { ...signedIn.setup, login: 'b' } })
  const { store: restarted } = await createStore(rows)
  expect(restarted.get('exact')?.discovered?.signedIn).toEqual({
    setup: { command: 'claude', env: 'gateway', login: 'b' },
    rows: 2
  })
})

it('keeps signed-in rows when Orca updates Claude, but not when its environment changed', async () => {
  for (const [env, listed] of [
    ['gateway', ['opus', 'gateway-model*', 'new']],
    ['none', ['new*']]
  ] as const) {
    const { store, check, ids } = await createStore()
    await check(signedIn)
    store.expireAgent('claude')
    const setup = { command: 'claude', login: 'a', env }
    await store.refresh('exact', 'claude', async (_models, _owner, publish) => {
      publish?.({ ...partial, setup })
      return { ...signedOut(row('new')), setup }
    })
    expect(ids()).toEqual(listed)
  }
})

it('treats a row saved by v1.4.322, which records no signed-in check, as main does', async () => {
  const saved = {
    agent: 'claude',
    fingerprint: 'exact',
    discovered: { origin: 'probe', at: 1, complete: true, models: signedIn.models },
    live: null
  }
  const { check, ids } = await createStore(new Map([['claude', JSON.stringify(saved)]]))
  expect(ids()).toEqual(['opus', 'gateway-model'])
  await check(signedOut(row('new')))
  expect(ids()).toEqual(['new*'])
})

it('changes nothing for Codex: signed-out lists replace, and half-finished checks wait for a change', async () => {
  const { store, check, ids, clock, rows } = await createStore()
  await check(signedIn, 'codex')
  await check(signedOut(row('new')), 'codex')
  expect(ids()).toEqual(['new*'])
  expect(rows.get('codex')).not.toContain('signedIn')

  await check(partial, 'codex')
  expect(store.failure('exact')).toBeNull()
  expect(store.get('exact')?.unavailable).toBeUndefined()
  clock.now += 24 * 60 * MINUTE
  expect(store.probeDue('exact')).toBe(false)
})

it('retries an unverified Codex refusal at once after a half-finished check', async () => {
  const { store, check, clock } = await createStore()
  await check(signedOut(row('new')), 'codex')
  await check({ ...partial, accountKnown: false }, 'codex')
  clock.now += MINUTE
  expect(store.probeDue('exact')).toBe(true)
})
