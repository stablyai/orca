import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { FOLDERS, HOME, harness, listing } from './agent-model-catalog-account-list-test-support'
import { agentModelCatalogFingerprint } from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const MINUTE = 60_000
const signedOut = (ids: string[]): AgentModelCatalogSuccess => ({
  ...listing(ids),
  unavailable: { reason: 'notSignedIn', account: 'system' }
})
const halfFinished = (ids: string[]): AgentModelCatalogSuccess => ({
  ...listing(ids),
  complete: false,
  accountKnown: false
})

/** A catalog on a real database, so `restart` reads only what was saved. */
async function catalog(agent: 'claude' | 'codex' = 'claude') {
  const directory = await mkdtemp(join(tmpdir(), 'orca-signed-out-claude-'))
  const clock = { now: 1_000_000 }
  let store: AgentModelCatalogStore
  let persistence: ReturnType<typeof createAgentModelCatalogFilePersistence> | undefined
  const restart = async () => {
    await persistence?.close()
    persistence = createAgentModelCatalogFilePersistence(directory)
    store = new AgentModelCatalogStore({ now: () => clock.now })
    await store.attachPersistence(persistence)
    store.observeInputs('list', 'setup')
  }
  onTestFinished(async () => {
    await persistence?.close()
    await rm(directory, { recursive: true, force: true })
  })
  await restart()
  return {
    clock,
    restart,
    store: () => store,
    check: (success: AgentModelCatalogSuccess) => store.refresh('list', agent, async () => success),
    ids: () => store.get('list')?.models.map(({ id }) => id)
  }
}

it('keeps a signed-in Claude list, never as verified, until a check adds a model or is signed in', async () => {
  const { check, ids, restart, store } = await catalog()
  // A macOS Keychain login: the list is saved, but never as verified across restarts.
  await check({ ...listing(['opus', 'gateway']), canPersistVerification: false })
  for (let round = 0; round < 2; round += 1) {
    await restart()
    expect(store().probeDue('list')).toBe(true)
    await check(signedOut(['opus']))
    expect(ids()).toEqual(['opus', 'gateway'])
    expect(store().verified(store().get('list')!)).toBe(false)
  }
  await check(signedOut(['opus', 'newer']))
  expect(ids()).toEqual(['opus', 'newer'])
  // That list came from a signed-out check, so the next one replaces it, shorter or not.
  await check(signedOut(['opus']))
  expect(ids()).toEqual(['opus'])
  await check(listing(['opus', 'gateway']))
  await check(listing(['opus']))
  expect(ids()).toEqual(['opus'])
})

it.each(['expireScopes', 'expireAgent'] as const)(
  'replaces the previous account or command list after %s, with or without a restart',
  async (notice) => {
    for (const restarts of [false, true]) {
      const { check, ids, restart, store } = await catalog()
      await check(listing(['opus', 'previous-account']))
      store()[notice]('claude')
      if (restarts) {
        await restart()
      }
      await check(signedOut(['opus']))
      expect(ids()).toEqual(['opus'])
    }
  }
)

it('leaves a doubted Claude list doubted after a half-finished check, retried 15 minutes later', async () => {
  const { check, clock, ids, store } = await catalog()
  await check(listing(['opus', 'gateway']))
  await check(signedOut(['opus']))
  store().observeInputs('list', 'changed')
  await check(halfFinished(['opus']))
  expect(ids()).toEqual(['opus', 'gateway'])
  expect(store().failure('list')?.unavailable?.reason).toBe('notSignedIn')
  expect(store().verified(store().get('list')!)).toBe(false)
  clock.now += 15 * MINUTE - 1
  expect(store().probeDue('list')).toBe(false)
  clock.now += 1
  expect(store().probeDue('list')).toBe(true)
})

it('never seeds the account-wide list from a half-finished Claude check', async () => {
  const clock = { now: 1_000_000 }
  let answer = listing(['opus', 'gateway'])
  const run = async () => answer
  const resolve = async () => ({ identity: 'claude', inputStamp: 'setup', run })
  const { service, store } = harness('claude', {
    store: new AgentModelCatalogStore({ now: () => clock.now }),
    probes: { claude: Object.assign(run, { resolve }) }
  })
  const accountWide = agentModelCatalogFingerprint({
    agent: 'claude',
    accountHome: HOME,
    wslDistro: null
  })
  await service.read({ agent: 'claude', workspacePath: FOLDERS.a, waitForListing: true })
  clock.now += 15 * MINUTE
  answer = halfFinished(['opus'])
  await service.demand({ agent: 'claude' })
  expect(store.get(accountWide)).toBeNull()
  clock.now += 15 * MINUTE
  answer = listing(['opus', 'gateway'])
  await service.demand({ agent: 'claude' })
  expect(store.get(accountWide)?.models.map(({ id }) => id)).toEqual(['opus', 'gateway'])
})

it('replaces a Codex list with its signed-out answer, as before', async () => {
  const { check, ids } = await catalog('codex')
  await check(listing(['gpt-a', 'gpt-b']))
  await check(signedOut(['gpt-a']))
  expect(ids()).toEqual(['gpt-a'])
})
