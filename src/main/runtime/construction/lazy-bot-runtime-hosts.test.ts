import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '#shared/bots/groups/bot-group-room-mail'
import { OrchestrationDb } from '../orchestration/db/orchestration-db'

const sessionId = 'bot-group-member-scout'
const room: BotGroup = {
  id: 'release',
  name: 'Release',
  hostId: 'local',
  revision: 1,
  folder: '/relocated/release',
  folderWorkspaceId: 'folder:release',
  createdAt: 0,
  members: [],
  replyMode: { kind: 'all' }
}

// Warm transforms outside the first test, then discard imports so even a filtered run honors doMock.
beforeAll(async () => {
  await import('../orca-runtime')
  vi.resetModules()
})

async function coldRuntime() {
  const { OrcaRuntimeService } = await import('../orca-runtime')
  const slot = await import('./bot-subsystems-slot')
  const hosts = await import('./lazy-bot-runtime-hosts')
  const quit = await import('../../host/host-shutdown-state')
  const runtime = new OrcaRuntimeService(null)
  const db = new OrchestrationDb(':memory:')
  runtime.parts.crew.setOrchestrationDb(db)
  onTestFinished(() => {
    runtime.parts.bots.botChatTreeIndex?.dispose()
    runtime.parts.orchestration.stopOrchestrationFederationRelay()
    db.close()
  })
  const address = botGroupRoomMailAddress(room.id)
  const mail = () => db.messages.insertMessage({ from: 'peer', to: address, subject: 'Answer' })
  const unread = () => db.botGroups.mail.listUnreadBotGroupRoomMail(address).map((row) => row.id)
  return { runtime, db, slot, hosts, quit, address, mail, unread }
}

afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock('../../bots/core/bot-subsystems')
  vi.doUnmock('../../bots/hosts/bot-structured-host')
  vi.resetModules()
})

it('discovers a legacy room and allocates just one home across overlapping recovery passes', async () => {
  vi.doMock('../../bots/hosts/bot-structured-host', async (load) => ({
    ...(await load<Record<string, unknown>>()),
    requireStructuredHost: async () => ({})
  }))
  const { runtime, db } = await coldRuntime()
  const { loadStoredBotGroups } = await import('../../bots/groups/bot-group-runtime-registry')
  const { migrateBotGroupHomes } = await import('../../bots/groups/bot-group-home-migration')
  db.botGroups.ensureBotGroupTables()
  const { folder: _folder, folderWorkspaceId: _id, ...fields } = room
  const legacy = { ...fields, anchorSessionId: 'old' }
  db.db.prepare('INSERT INTO bot_groups VALUES (?, ?)').run(room.id, JSON.stringify(legacy))
  const groups = (await loadStoredBotGroups(runtime))!
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  let allocated = 0
  vi.spyOn(runtime.parts.bots.records, 'createGroupHome').mockImplementation(async () => {
    const folder = `release-${++allocated}`
    started.resolve()
    await finish.promise
    return { folder, folderWorkspaceId: `folder:${folder}` }
  })
  const first = migrateBotGroupHomes(groups, () => true)
  await started.promise
  const second = migrateBotGroupHomes(groups, () => true)
  finish.resolve()
  await Promise.all([first, second])
  expect(groups.homeFolderIds()).toEqual(['folder:release-1'])
  expect(groups.store.get(room.id).folderWorkspaceId).toBe('folder:release-1')
})

it('keeps broken room storage closed and retries after the old messages table is repaired', async () => {
  const { runtime, db, hosts, mail, unread } = await coldRuntime()
  const { loadStoredBotGroups } = await import('../../bots/groups/bot-group-runtime-registry')
  const { botGroupSessionMembershipCurrent } =
    await import('../../bots/groups/bot-group-session-access')
  db.db.exec(`CREATE TABLE bot_groups (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE bot_group_messages (sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL, record TEXT NOT NULL);
    INSERT INTO bot_group_messages(id, group_id, record) VALUES ('old', 'release', '{')`)
  db.botGroups.records.putBotGroup({ ...room, members: [{ botId: 'scout', sessionId }] })
  const pending = mail()
  const deleted = botGroupRoomMailAddress('deleted')
  db.messages.insertMessage({ from: 'peer', to: deleted, subject: 'Answer' })
  await expect(loadStoredBotGroups(runtime)).resolves.toBeNull()
  expect(db.botGroups.mail.listUnreadBotGroupRoomMail(deleted)).toEqual([])
  expect(unread()).toEqual([pending.id])
  expect(botGroupSessionMembershipCurrent(runtime, sessionId)).toBe(false)
  expect(hosts.lazyBotMailOwner(runtime).mailHeld(sessionId)).toBe(true)
  db.db.exec("DELETE FROM bot_group_messages WHERE id = 'old'")
  expect((await loadStoredBotGroups(runtime))?.store.memberOf(sessionId)?.group.id).toBe('release')
})

it('keeps both recovery and live room mail unread during a quit, then resumes on veto', async () => {
  const { runtime, db, slot, quit, hosts, address, mail, unread } = await coldRuntime()
  await slot.loadBotSubsystems()
  db.botGroups.ensureBotGroupTables()
  db.botGroups.records.putBotGroup(room)
  const stored = mail()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  hosts.restoreBotGroups(runtime, () => true)
  quit.markHostQuitPending()
  runtime.parts.window.windowOwnership.freezeForQuit()
  await vi.advanceTimersByTimeAsync(0)
  expect(unread()).toEqual([stored.id])
  const live = mail()
  runtime.parts.mail.notifyMessageArrived(address)
  expect(unread()).toEqual([stored.id, live.id])
  quit.clearHostQuitPending()
  runtime.parts.window.windowOwnership.resumeAfterQuitAborted()
  await vi.advanceTimersByTimeAsync(1)
  expect(unread()).toEqual([])
})

it('preserves a reserved turn if recovery loses its database during native admission', async () => {
  const { runtime, slot } = await coldRuntime()
  const groups = (await slot.loadBotSubsystems()).runtimeBotGroups(runtime)
  groups.store.put(room)
  const turn = {
    operationId: 'reserved',
    botId: 'scout',
    botName: 'Scout',
    avatar: null,
    agent: 'claude',
    sessionId
  } as const
  const post = groups.store.append(
    {
      id: 'post',
      groupId: room.id,
      author: { kind: 'owner' },
      text: 'Ship?',
      createdAt: 0,
      turns: [turn]
    },
    new Map([[turn.operationId, 'context']])
  )
  const { deliverTurn } = await import('../../bots/groups/bot-group-delivery')
  const host = Promise.withResolvers<void>()
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockReturnValue(host.promise)
  let current = true
  const recovering = deliverTurn(groups, post, turn, undefined, () => current)
  current = false
  host.reject(new Error('host stopped'))
  await recovering
  expect(groups.store.pendingContext(turn.operationId)).toBe('context')
  expect(groups.store.message(post.id)?.turns[0]?.error).toBeUndefined()
})

it('retains a saved room’s mail across a rejected import', async () => {
  const { runtime, db, slot, address, mail, unread } = await coldRuntime()
  db.botGroups.ensureBotGroupTables()
  db.botGroups.records.putBotGroup(room)
  const late = mail()
  vi.doMock('../../bots/core/bot-subsystems', () => {
    throw new Error('transient import failure')
  })
  runtime.parts.mail.notifyMessageArrived(address)
  await expect(slot.loadBotSubsystems()).rejects.toThrow()
  expect(unread()).toEqual([late.id])
  vi.doUnmock('../../bots/core/bot-subsystems')
  await slot.loadBotSubsystems()
  expect(unread()).toEqual([])
})

it('keeps accepted owner turns pending when shutdown interrupts host installation', async () => {
  const { runtime, slot, quit } = await coldRuntime()
  const groups = (await slot.loadBotSubsystems()).runtimeBotGroups(runtime)
  const bots = ['Bob', 'Eve'].map((name) => makeTestBot({ id: name, name }))
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue(bots)
  groups.store.put({
    ...room,
    members: bots.map(({ id }) => ({ botId: id, sessionId: `bot-group-member-${id}` }))
  })
  const host = Promise.withResolvers<void>()
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockReturnValue(host.promise)
  await groups.send({ groupId: room.id, messageId: 'owner', revision: 1, text: 'Check' })
  expect(groups.deliveries.size).toBe(2)
  quit.markHostQuitPending()
  quit.markHostShuttingDown()
  host.reject(new Error('structured_sessions_shutting_down'))
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  expect(
    groups.store
      .pending()
      .map(({ turn }) => turn.botId)
      .sort()
  ).toEqual(['Bob', 'Eve'])
  expect(groups.store.message('owner')?.turns.map((turn) => turn.error)).toEqual([
    undefined,
    undefined
  ])
})
