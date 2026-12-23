import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { saveBotUpdate } from '../bots/bot-controller-store'
import { WebhookHostLedger } from '../webhooks/webhook-host-ledger'
import { webhookBotFiles } from '../webhooks/webhook-host-bot-files'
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

  it.each(['ready', 'signed out', 'blocked', 'updated concurrently', 'another owner'])(
    'protects hooks before committing a Blue bot when its file is %s',
    async (condition) => {
      const ordinary = makeTestBot({ id: 'existing', agent: 'codex' })
      const blue = makeTestBot({
        ...ordinary,
        launch: { model: 'alpha', options: { cyberAccessProgram: 'daybreakBlue' } }
      })
      seed({ bots: [ordinary] })
      const store = createStore()
      const hook = {
        hookId: 'wh_1111111111111111',
        botId: ordinary.id,
        automationId: 'rule',
        epoch: 5,
        state: 'live'
      } as const
      // Webhook files belong to the host, separate from the profile database.
      const root = join(testState.dir, 'host')
      const files = webhookBotFiles(store)
      new WebhookHostLedger(root, () => 'owner', files.current).saveHook(hook)
      const other = condition === 'another owner'
      const owner = other ? 'other' : 'owner'
      const ledger = new WebhookHostLedger(
        root,
        () => (condition === 'signed out' ? null : owner),
        files.current
      )
      const detach = files.protect(ledger)
      if (condition !== 'signed out') {
        expect(ledger.hooks()).toEqual(other ? [] : [hook])
      }
      const changed = condition === 'updated concurrently'
      const blocked = condition === 'blocked' || changed || other
      if (condition === 'blocked') {
        mkdirSync(join(root, 'webhook-host-daybreak.json'))
      }
      const home = join(testState.dir, 'home.json')
      writeFileSync(home, 'before')
      const update = saveBotUpdate(store, ordinary, blue, async (value) => {
        if (condition === 'blocked' && value === ordinary) {
          throw new Error('Home cannot be restored')
        }
        writeFileSync(home, value === ordinary ? 'before' : 'after')
      })
      const latest = changed ? { ...hook, epoch: 6 } : hook
      if (changed) {
        // Invalidate the in-flight read before it can publish its snapshot.
        ledger.saveHook(latest)
      }
      if (blocked) {
        await expect(update).rejects.toThrow()
        expect(readFileSync(home, 'utf8')).toBe('before')
        expect(store.getBots()[0]?.launch).toBeUndefined()
      } else {
        await update
      }
      detach()
      await quit(store)
      // Simulate exit before the connector's after-save listener. Only the profile and hook files survive.
      expect(readPersistedState().bots?.map((bot) => bot.id)).toEqual(blocked ? [ordinary.id] : [])
      const visible = (name: string) =>
        existsSync(join(root, name)) ? JSON.parse(readFileSync(join(root, name), 'utf8')).hooks : []
      expect(visible('webhook-host.json')).toEqual(blocked ? [latest] : [])
      expect(visible('webhook-host-newer-agents.json')).toEqual([])
      if (!blocked) {
        const restored = new WebhookHostLedger(
          root,
          () => 'owner',
          () => new Map([[ordinary.id, 'daybreak']])
        )
        expect(restored.hooks()).toEqual([hook])
      }
    }
  )

  it('restores Home before rolling a failed profile write back, even if the first repair fails', async () => {
    const ordinary = makeTestBot({ id: 'existing', name: 'Before', agent: 'codex' })
    const blue = makeTestBot({
      ...ordinary,
      name: 'After',
      launch: { model: 'alpha', options: { cyberAccessProgram: 'daybreakBlue' } }
    })
    seed({ bots: [ordinary] })
    const store = createStore()
    const file = join(testState.dir, 'home.json')
    const flush = store.flushPendingOrThrowAsync.bind(store)
    const failure = vi
      .spyOn(store, 'flushPendingOrThrowAsync')
      .mockImplementationOnce(async (opts) => {
        await flush(opts)
        expect(readPersistedState().botsRequiringDaybreak?.[0]?.name).toBe('After')
        throw new Error('profile')
      })
    let blocked = true
    const update = saveBotUpdate(
      store,
      ordinary,
      blue,
      async (value) => {
        if (value.name === 'Before' && blocked) {
          blocked = false
          throw new Error('Home temporarily unavailable')
        }
        writeFileSync(file, value.name)
      },
      true
    )
    await expect(update).rejects.toThrow('profile')
    failure.mockRestore()
    expect(readFileSync(file, 'utf8')).toBe('Before')
    expect(readPersistedState().bots?.[0]?.name).toBe('Before')
    expect(store.getBots()[0]?.launch).toBeUndefined()
    await quit(store)
  })

  it.each(['ready', 'rollback', 'retry', 'signed out', 'another owner', 'switched', 'refresh'])(
    'keeps hooks protected until the matching profile write is durable (%s)',
    async (scenario) => {
      const ordinary = makeTestBot({ id: 'existing', agent: 'codex' })
      const blue = makeTestBot({
        ...ordinary,
        launch: { model: 'alpha', options: { cyberAccessProgram: 'daybreakBlue' } }
      })
      seed({ bots: [], botsRequiringDaybreak: [blue] })
      const store = createStore()
      const files = webhookBotFiles(store)
      let account =
        scenario === 'signed out' ? null : scenario === 'another owner' ? 'other' : 'owner'
      const ledger = new WebhookHostLedger(testState.dir, () => account, files.current)
      const detach = files.protect(ledger)
      new WebhookHostLedger(testState.dir, () => 'owner', files.current).saveHook({
        hookId: 'wh_1111111111111111',
        botId: ordinary.id,
        automationId: 'rule',
        epoch: 5,
        state: 'live',
        change: { state: 'paused', operationId: 'pause' }
      })
      const visible = () =>
        JSON.parse(readFileSync(join(testState.dir, 'webhook-host.json'), 'utf8')).hooks
      if (scenario === 'another owner') {
        await expect(saveBotUpdate(store, blue, ordinary, async () => {})).rejects.toThrow()
        expect(store.getBots()[0]?.launch).toEqual(blue.launch)
        expect(visible()).toEqual([])
        detach()
        await quit(store)
        return
      }
      if (scenario === 'retry') {
        // A failure can outlive the controller. A later successful save must finish the move.
        const release = await store.prepareBotUpdate(blue, ordinary)
        store.saveBot(ordinary)
        const failed = vi
          .spyOn(store, 'flushPendingOrThrowAsync')
          .mockRejectedValue(new Error('full'))
        await release?.(false)
        await expect(store.flushPendingOrThrowAsync({ trackedOnly: true })).rejects.toThrow('full')
        failed.mockRestore()
        ledger.refile()
        expect(visible()).toEqual([])
        store.saveBot({ ...ordinary, name: 'Renamed' })
        await store.flushPendingOrThrowAsync({ trackedOnly: true })
        await vi.waitFor(() => expect(visible()).toHaveLength(1))
      } else {
        const flush = store.flushPendingOrThrowAsync.bind(store)
        const save = vi
          .spyOn(store, 'flushPendingOrThrowAsync')
          .mockImplementationOnce(async (opts) => {
            ledger.refile()
            expect(visible()).toEqual([])
            if (scenario === 'rollback') {
              throw new Error('full')
            }
            await flush(opts)
            if (scenario === 'switched') {
              account = 'other'
            }
            if (scenario === 'refresh') {
              vi.spyOn(ledger, 'refile').mockImplementationOnce(() => {
                throw new Error('registration refresh unavailable')
              })
            }
          })
        const update = () => saveBotUpdate(store, blue, ordinary, async () => {})
        if (scenario === 'rollback') {
          await expect(update()).rejects.toThrow('full')
          expect(store.getBots()[0]?.launch).toEqual(blue.launch)
          expect(readPersistedState().bots ?? []).toEqual([])
          expect(visible()).toEqual([])
        }
        await update()
        save.mockRestore()
        if (scenario === 'switched') {
          expect(readPersistedState().bots?.[0]?.id).toBe(ordinary.id)
          expect(visible()).toEqual([])
          expect(ledger.hooks()).toEqual([])
          const edit = { ...ordinary, name: 'Another name' }
          await expect(saveBotUpdate(store, ordinary, edit, async () => {})).rejects.toThrow()
          expect(store.getBots()[0]?.name).toBe(ordinary.name)
          account = 'owner'
          await vi.waitFor(() => expect(visible()).toHaveLength(1), { timeout: 5000 })
        }
      }
      expect(readPersistedState().bots?.map((bot) => bot.id)).toEqual([ordinary.id])
      expect(visible()).toMatchObject([
        { botId: ordinary.id, epoch: 5, change: { state: 'paused', operationId: 'pause' } }
      ])
      detach()
      await quit(store)
    }
  )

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
