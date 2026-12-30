import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { partitionPersistedBots } from '../../shared/bot-types'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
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
    const unknownAgent = { ...makeTestBot({ id: 'future' }), agent: '123-future-agent' }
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

  const row = (i: number) => ({ id: `${i}`, name: 'P', source: 'github', workspaceId: '501' })
  const rows = (count: number) => Array.from({ length: count }, (_, i) => row(i))
  const texts = (count: number) => Array.from({ length: count }, (_, i) => `${i}`)

  const overLimits = [
    { members: rows(205) },
    { slackApps: texts(9).map((i) => ({ appId: `A${i}`, teamId: `T${i}` })) },
    { linearWorkspaces: texts(9).map((i) => ({ workspaceId: `w${i}`, workspaceName: 'W' })) },
    { github: { removedInstallationIds: texts(101) } },
    { skillProjects: texts(21) },
    { discordServers: texts(8).map((i) => ({ guildId: `10000000000000000${i}`, guildName: 'G' })) },
    {
      teamsCompanies: texts(9).map((i) => ({
        companyId: `00000000-0000-0000-0000-00000000000${i}`,
        state: 'unknown',
        since: 1
      }))
    },
    {
      telegramBots: texts(9).map((i) => ({
        telegramBotId: `100${i}`,
        botName: 'B',
        botUsername: 'b_bot'
      }))
    },
    { larkApps: texts(9).map((i) => ({ appId: `cli_${i}`, region: 'lark' })) },
    { handedPairedWorkspaces: texts(51).map((i) => ({ environmentId: 'e', worktreeId: i })) }
  ]

  it.each(overLimits)(
    'loads a bot whose list is over its limit, saved where no older build drops it: %o',
    async (long) => {
      const large = { ...makeTestBot({ id: 'large', folder: 'large' }), ...long }
      const last = makeTestBot({ id: 'last', folder: 'last' })
      // `bots`: just written by a build with the limit. `botsUnreadable`: after that build restarted.
      for (const before of [
        { bots: [makeTestBot(), large, last] },
        { bots: [makeTestBot(), last], botsUnreadable: [large] }
      ]) {
        seed(before)
        for (let load = 0; load < 2; load++) {
          const store = createStore()
          expect(store.getBots().find((bot) => bot.id === 'large')).toMatchObject(long)
          expect(store.getBots()).toHaveLength(3)
          await quit(store)
          const saved = readPersistedState()
          expect(saved.bots?.map((bot) => bot.id)).toEqual(['bot-1', 'last'])
          expect(saved.botsOverLimits).toEqual([expect.objectContaining({ id: 'large', ...long })])
          expect(saved.botsUnreadable).toBeUndefined()
        }
        rmSync(testState.dir, { recursive: true, force: true })
      }
    }
  )

  it.each(overLimits)(
    'picks the copy older builds had live when a bot is saved twice: %o',
    (long) => {
      const refused = ['members', 'slackApps', 'linearWorkspaces', 'github', 'skillProjects']
      const [over, within] = [
        { ...makeTestBot({ name: 'Over' }), ...long },
        makeTestBot({ name: 'Within' })
      ]
      // Older builds never had a refused copy live; one with a cut list was live when it came first.
      const winner = refused.includes(Object.keys(long)[0]!) ? 'Within' : 'Over'
      expect(partitionPersistedBots([over, within], []).bots.map((bot) => bot.name)).toEqual([
        winner
      ])
      expect(partitionPersistedBots([within, over], []).bots.map((bot) => bot.name)).toEqual([
        'Within'
      ])
    }
  )

  it('saves a bot apart while its list is over the limit, in its place in the order', async () => {
    seed({ bots: ['a', 'b', 'c'].map((id) => makeTestBot({ id, folder: id })) })
    // The first save of a seeded profile writes everything; later ones only what changed.
    await quit(createStore())
    const store = createStore()
    store.saveBot({ ...store.getBots()[1]!, members: rows(201) })
    // Before a quit writes everything: a crash after this save must not lose the bot.
    await store.flushPendingOrThrowAsync({ trackedOnly: true })
    expect(readPersistedState().bots?.map((bot) => bot.id)).toEqual(['a', 'c'])
    expect(readPersistedState().botsOverLimits?.map((bot) => bot.id)).toEqual(['b'])
    await quit(store)

    const reopened = createStore()
    expect(reopened.getBots().map((bot) => bot.id)).toEqual(['a', 'b', 'c'])
    reopened.saveBot({ ...reopened.getBots()[1]!, members: rows(200) })
    expect(reopened.getBots().map((bot) => bot.id)).toEqual(['a', 'b', 'c'])
    await quit(reopened)
    expect(readPersistedState().bots?.map((bot) => bot.members.length)).toEqual([0, 200, 0])
    expect(readPersistedState().botsOverLimits).toBeUndefined()
  })

  it('never lets an old copy over the limit bring back someone removed since', async () => {
    const share = { kind: 'invite', shareId: 'old', email: 'removed@example.com', addedAt: 1 }
    const old = { ...makeTestBot({ name: 'Old' }), members: rows(205), shares: [share] }
    const now = { ...makeTestBot({ name: 'Now' }), members: rows(200) }
    for (const saved of [
      { bots: [old, now] },
      { bots: [now, old] },
      { bots: [now], botsOverLimits: [old] },
      { bots: [now], botsUnreadable: [old] }
    ]) {
      seed(saved)
      for (let load = 0; load < 2; load++) {
        const store = createStore()
        const [bot, ...others] = store.getBots()
        expect([bot?.name, bot?.members.length, bot?.shares, others]).toEqual([
          'Now',
          200,
          undefined,
          []
        ])
        await quit(store)
      }
      expect(JSON.stringify(readPersistedState())).not.toContain('removed@example.com')
      rmSync(testState.dir, { recursive: true, force: true })
    }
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
