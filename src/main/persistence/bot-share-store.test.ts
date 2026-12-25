import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from './persistence-test-harness'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { moveRecordSharesToStore } from '../../shared/bots/sharing/bot-share-store'
import type { BotShare } from '../../shared/bots/bot-team-shares'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const ACCOUNT_SHARE = {
  kind: 'account',
  shareId: 'share-1',
  accountId: 'acct-1',
  email: 'ada@example.com',
  addedAt: 1,
  acceptedAt: 2,
  futureShareField: 'kept'
}
const INVITE = { kind: 'invite', shareId: 'share-2', email: 'bo@example.com', addedAt: 3 }
// A kind this build doesn't know: another build's share, kept as it was.
const NEWER_SHARE = { kind: 'team', shareId: 'share-3', teamId: 't-1' }

describe("agents' shares", () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-shares-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('move off agent records an earlier preview saved, every share intact, and stay off them', async () => {
    writeDataFile({
      schemaVersion: 1,
      repos: [],
      worktreeMeta: {},
      settings: {},
      ui: {},
      githubCache: { pr: {}, issue: {} },
      workspaceSession: {},
      botsPermissionDefaultMigrated: true,
      bots: [
        {
          ...makeTestBot(),
          shares: [ACCOUNT_SHARE, INVITE, NEWER_SHARE],
          sharePeopleOrder: ['acct-1']
        },
        makeTestBot({ id: 'bot-2', name: 'Unshared', folder: 'unshared' })
      ]
    })
    const store = createStore()
    expect(store.getBots().map((bot) => bot.shares)).toEqual([[ACCOUNT_SHARE, INVITE], undefined])
    await store.flushAsync()
    await closeTestStores()

    const saved = readPersistedState()
    expect(
      saved.bots?.map((bot) => Object.keys(bot).filter((key) => key.startsWith('share')))
    ).toEqual([[], []])
    expect(saved.botShares).toEqual({
      'bot-1': { shares: [ACCOUNT_SHARE, INVITE, NEWER_SHARE], sharePeopleOrder: ['acct-1'] }
    })

    // A share the owner adds is saved to the store too; the record still holds none.
    const reopened = createStore()
    const [bot] = reopened.getBots()
    const added = {
      kind: 'invite' as const,
      shareId: 'share-4',
      email: 'cy@example.com',
      addedAt: 4
    }
    reopened.saveBot({ ...bot!, name: 'Renamed', shares: [...bot!.shares!, added] })
    await reopened.flushAsync()
    await closeTestStores()

    const after = readPersistedState()
    expect(after.bots?.[0]).not.toHaveProperty('shares')
    expect(after.botShares?.['bot-1']).toEqual({
      shares: [ACCOUNT_SHARE, INVITE, added, NEWER_SHARE],
      sharePeopleOrder: ['acct-1']
    })
    expect(createStore().getBots()[0]).toMatchObject({
      name: 'Renamed',
      shares: [ACCOUNT_SHARE, INVITE, added]
    })
  })

  function profileWith(fields: Record<string, unknown>): void {
    writeDataFile({
      schemaVersion: 1,
      repos: [],
      worktreeMeta: {},
      settings: {},
      ui: {},
      githubCache: { pr: {}, issue: {} },
      workspaceSession: {},
      botsPermissionDefaultMigrated: true,
      ...fields
    })
  }

  it("keep an agent's shares on its record, as saved, when its store entry is a shape this build can't read", async () => {
    const newerEntry = { shares: { byTeam: ['t-1'] } }
    profileWith({ bots: [makeTestBot()], botShares: { 'bot-1': newerEntry } })
    const store = createStore()
    const invite: BotShare = {
      kind: 'invite',
      shareId: 'share-2',
      email: 'bo@example.com',
      addedAt: 3
    }
    store.saveBot({ ...store.getBots()[0]!, shares: [invite] })
    // What this session reads is what a restart reads.
    expect(store.getBots()[0]!.shares).toEqual([INVITE])
    await store.flushAsync()
    await closeTestStores()

    expect(readPersistedState().botShares).toEqual({ 'bot-1': newerEntry })
    expect(createStore().getBots()[0]!.shares).toEqual([INVITE])
  })

  it("leave a share store of a shape this build can't read as it was, and keep shares on records", async () => {
    const newerStore = ['a newer build keeps shares another way']
    profileWith({
      bots: [{ ...makeTestBot(), shares: [INVITE] }],
      botShares: newerStore
    })
    const store = createStore()
    expect(store.getBots()[0]!.shares).toEqual([INVITE])
    store.saveBot({ ...store.getBots()[0]!, name: 'Renamed' })
    await store.flushAsync()
    await closeTestStores()

    expect(readPersistedState().botShares).toEqual(newerStore)
    expect(createStore().getBots()[0]).toMatchObject({ name: 'Renamed', shares: [INVITE] })
  })

  it("keep a share store of a shape this build can't read as it was when an agent is deleted", async () => {
    const newerStore = ['a newer build keeps shares another way']
    profileWith({
      bots: [makeTestBot(), makeTestBot({ id: 'bot-2', name: 'Other', folder: 'other' })],
      botShares: newerStore
    })
    const store = createStore()
    expect(store.removeBot({ id: 'bot-1', hostId: 'local' })).toBe(true)
    await store.flushAsync()
    await closeTestStores()

    expect(readPersistedState().botShares).toEqual(newerStore)
  })

  it('move every record share without an id, beside the store’s own', () => {
    const storeNoId = { kind: 'team', teamId: 't-1' }
    const recordNoId = { kind: 'team', teamId: 't-2' }
    const moved = moveRecordSharesToStore([{ id: 'bot-1', shares: [recordNoId] }], {
      'bot-1': { shares: [storeNoId] }
    })
    expect(moved.store).toEqual({ 'bot-1': { shares: [storeNoId, recordNoId] } })
  })
})
