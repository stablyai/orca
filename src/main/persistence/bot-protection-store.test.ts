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

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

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

describe('bot protection across an older build', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-protection-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('is saved apart from the record, and goes when cleared or when the bot is deleted', async () => {
    profileWith({
      bots: [makeTestBot(), makeTestBot({ id: 'bot-2', name: 'Other', folder: 'other' })]
    })
    const store = createStore()
    store.saveBot(...store.getBots().map((bot) => ({ ...bot, protected: true })))
    await store.flushPendingOrThrowAsync()
    expect(readPersistedState().botsProtected).toEqual({ 'bot-1': true, 'bot-2': true })

    store.saveBot({ ...store.getBots()[0]!, protected: false })
    await store.flushPendingOrThrowAsync()
    expect(readPersistedState().botsProtected).toEqual({ 'bot-2': true })

    store.removeBot({ id: 'bot-2', hostId: 'local' })
    await store.flushPendingOrThrowAsync()
    expect(readPersistedState().botsProtected).toBeUndefined()
  })

  it('returns after an older build saved the record without the flag, until it is cleared', async () => {
    // What an older build leaves: a record without `protected`, and the key it doesn't know.
    profileWith({ bots: [makeTestBot()], botsProtected: { 'bot-1': true } })
    const store = createStore()
    expect(store.getBots()[0]!.protected).toBe(true)

    store.saveBot({ ...store.getBots()[0]!, protected: false })
    await store.flushAsync()
    await closeTestStores()
    expect(createStore().getBots()[0]!.protected).toBe(false)
  })

  it('ignores malformed saved entries and drops them on the next save', async () => {
    profileWith({
      bots: [makeTestBot()],
      botsProtected: { 'bot-1': 'true', 'bot-9': 1, 'bot-8': true }
    })
    const store = createStore()
    expect(store.getBots()[0]!.protected).toBeUndefined()
    store.saveBot(store.getBots()[0]!)
    await store.flushAsync()
    expect(readPersistedState().botsProtected).toEqual({ 'bot-8': true })
  })

  it('ignores a saved value that is not a map', async () => {
    profileWith({ bots: [makeTestBot({ id: '0' })], botsProtected: [true] })
    const store = createStore()
    expect(store.getBots()[0]!.protected).toBeUndefined()
    await store.flushAsync()
    expect(readPersistedState().botsProtected).toBeUndefined()
  })
})
