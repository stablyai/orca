import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

describe('unreadable bot records', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-unreadable-bots-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  function seed(fields: Record<string, unknown>): void {
    writeDataFile({
      ...getDefaultPersistedState(testState.dir),
      botsPermissionDefaultMigrated: true,
      ...fields
    })
  }

  async function quit(store: ReturnType<typeof createStore>): Promise<void> {
    await store.flushFinalOrThrowAsync()
    await closeTestStores()
  }

  it('keeps Blue bots out of legacy launch lists until the owner opts out', async () => {
    const ordinary = makeTestBot({ id: 'plain' })
    const blue = makeTestBot({
      id: 'blue',
      agent: 'codex',
      launch: { model: 'alpha', options: { cyberAccessProgram: 'daybreakBlue' } }
    })
    seed({ bots: [ordinary] })
    const store = createStore()
    store.saveBot(blue)
    await store.flushPendingOrThrowAsync({ trackedOnly: true })
    const saved = readPersistedState()
    expect([...(saved.bots ?? []), ...(saved.botsNewerAgents ?? [])].map((bot) => bot.id)).toEqual([
      'plain'
    ])
    await quit(store)

    const reopened = createStore()
    expect(reopened.getBots().map((bot) => bot.id)).toEqual(['plain', 'blue'])
    expect(reopened.getBots()[1]?.launch).toEqual(blue.launch)
    reopened.saveBot({ ...blue, launch: { model: 'alpha' } })
    await quit(reopened)
    expect(readPersistedState().bots?.map((bot) => bot.id)).toEqual(['plain', 'blue'])
    expect(createStore().getBots()[1]?.launch).toEqual({ model: 'alpha' })
  })

  it('keeps every unreadable home across repeated quits without exposing it as a bot', async () => {
    const records = Array.from({ length: 17 }, (_, i) =>
      makeTestBot({ id: `bot-${i}`, folder: `沈聽晚 shen-tingwan ${i}` })
    )
    seed({ bots: records })
    for (let load = 0; load < 2; load++) {
      const store = createStore()
      expect(store.getBots()).toEqual([])
      await quit(store)
      expect(readPersistedState().botsUnreadable).toEqual(records)
    }
  })

  it('isolates unreadable records and their shares while readable bots can be edited and deleted', async () => {
    const unreadable = {
      ...makeTestBot({ id: 'legacy', folder: '旧 名字' }),
      shares: [{ kind: 'team', teamId: 'future-team' }],
      futureField: { keep: true }
    }
    const unknownAgent = { ...makeTestBot({ id: 'future' }), agent: 'future-agent' }
    seed({
      bots: [makeTestBot(), unreadable],
      botsNewerAgents: [unknownAgent]
    })

    const store = createStore()
    expect(store.getBots().map((bot) => bot.id)).toEqual(['bot-1'])
    store.saveBot({ ...store.getBots()[0]!, name: 'Renamed' })
    await quit(store)
    const saved = readPersistedState()
    expect(saved.botsUnreadable).toEqual([unreadable, unknownAgent])
    expect(saved.botShares?.['legacy']).toBeUndefined()

    const reopened = createStore()
    expect(reopened.getBots().map((bot) => bot.name)).toEqual(['Renamed'])
    expect(reopened.removeBot({ id: 'bot-1', hostId: 'local' })).toBe(true)
    await reopened.flushPendingOrThrowAsync({ trackedOnly: true })
    expect(readPersistedState().botsUnreadable).toEqual([unreadable, unknownAgent])
    await quit(reopened)
    expect(readPersistedState().botsUnreadable).toEqual([unreadable, unknownAgent])
    expect(createStore().getBots()).toEqual([])
  })

  it('drops the legacy Ask default from quarantined records in the one-time permission migration', async () => {
    const legacy = makeTestBot({ id: 'legacy', folder: '旧 名字' })
    const { permissionMode: _legacyAsk, ...followsSettings } = legacy
    seed({ bots: [legacy], botsPermissionDefaultMigrated: undefined })
    await quit(createStore())
    expect(readPersistedState().botsUnreadable).toEqual([followsSettings])
  })

  it('restores records this build can now read, even without a bots domain', async () => {
    seed({ botsUnreadable: [makeTestBot()] })
    const store = createStore()
    expect(store.getBots().map((bot) => bot.id)).toEqual(['bot-1'])
    await quit(store)
    expect(readPersistedState().botsUnreadable).toBeUndefined()
    expect(
      createStore()
        .getBots()
        .map((bot) => bot.id)
    ).toEqual(['bot-1'])
  })

  it('keeps shares from valid duplicates but retires the rejected copy on explicit deletion', async () => {
    const duplicateShare = { kind: 'invite', shareId: 's1', email: 'ada@example.com', addedAt: 1 }
    const staleShare = { ...duplicateShare, shareId: 's2', email: 'old@example.com' }
    const rejected = makeTestBot({ folder: '旧 名字' })
    seed({
      bots: [makeTestBot(), rejected, { ...makeTestBot(), shares: [duplicateShare] }],
      botsUnreadable: [{ ...makeTestBot({ name: 'Stale' }), shares: [staleShare] }]
    })
    const store = createStore()
    expect(store.getBots().map(({ name, shares }) => ({ name, shares }))).toEqual([
      { name: 'Reviewer', shares: [duplicateShare] }
    ])
    await quit(store)
    expect(readPersistedState().botsUnreadable).toEqual([rejected])

    const reopened = createStore()
    expect(reopened.removeBot({ id: 'bot-1', hostId: 'local' })).toBe(true)
    await reopened.flushPendingOrThrowAsync({ trackedOnly: true })
    expect(readPersistedState().botsUnreadable).toBeUndefined()
    await quit(reopened)
    expect(createStore().getBots()).toEqual([])
  })
})
