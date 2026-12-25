import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBot } from '../../bots/bot.test-fixture'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { botGroupRoomMailAddress } from '../../../shared/bots/groups/bot-group-room-mail'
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
  const quit = await import('../../startup/quit/host-shutdown-state')
  const runtime = new OrcaRuntimeService(null)
  const db = new OrchestrationDb(':memory:')
  runtime.setOrchestrationDb(db)
  onTestFinished(() => {
    runtime.botChatTreeIndex?.dispose()
    runtime.stopOrchestrationFederationRelay()
    db.close()
  })
  const address = botGroupRoomMailAddress(room.id)
  const mail = () => db.insertMessage({ from: 'peer', to: address, subject: 'Answer' })
  const unread = () => db.listUnreadBotGroupRoomMail(address).map((row) => row.id)
  return { runtime, db, slot, hosts, quit, address, mail, unread }
}

afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock('../../bots/bot-subsystems')
  vi.doUnmock('../../bots/hosts/bot-structured-host')
  vi.resetModules()
})

it('installs the deferred hosts once after a quit veto, even across back-to-back attempts', async () => {
  const { runtime, slot, quit } = await coldRuntime()
  const original = runtime.botSessions
  quit.markHostQuitPending()
  runtime.windowOwnership.freezeForQuit()
  await slot.loadBotSubsystems()
  expect(runtime.botChatTreeIndex).toBeNull()
  quit.clearHostQuitPending()
  quit.markHostQuitPending()
  await slot.loadBotSubsystems()
  expect(runtime.botSessions).toBe(original)
  quit.clearHostQuitPending()
  runtime.windowOwnership.resumeAfterQuitAborted()
  await slot.loadBotSubsystems()
  const installed = runtime.botChatTreeIndex
  expect(installed).not.toBeNull()
  expect(runtime.botSessions).not.toBe(original)
  quit.markHostQuitPending()
  quit.clearHostQuitPending()
  await slot.loadBotSubsystems()
  expect(runtime.botChatTreeIndex).toBe(installed)
})

it('holds immediate group mail until membership is verified, without holding ordinary sessions', async () => {
  const { runtime, db, slot, hosts, mail } = await coldRuntime()
  const owner = hosts.lazyBotMailOwner(runtime)
  const message = mail()
  expect(owner.mailHeld('ordinary')).toBe(false)
  expect(owner.narrowBatch('ordinary', [message]).messages).toEqual([message])
  expect(owner.mailHeld(sessionId)).toBe(true)
  expect(owner.narrowBatch(sessionId, [message])).toEqual({ messages: [], ended: [] })
  const send = () =>
    owner.beforeSend({
      sessionId,
      dispatchId: null,
      operationId: 'turn',
      expectedRuntimeFence: 1,
      body: { kind: 'message', role: 'user', blocks: [] },
      stillOwed: () => true
    })
  expect(send).toThrow()
  await slot.loadBotSubsystems()
  expect(owner.mailHeld(sessionId)).toBe(true)
  expect(send).toThrow()
  db.putBotGroup({ ...room, members: [{ botId: 'scout', sessionId }] })
  expect(owner.mailHeld(sessionId)).toBe(false)
  db.putBotGroup(room)
  expect(owner.mailHeld(sessionId)).toBe(true)
})

it('lists a moved room after its last bot leaves without starting bots for an empty database', async () => {
  const { runtime, db, slot } = await coldRuntime()
  const { BOT_GROUP_METHODS } = await import('../rpc/methods/bot-groups')
  const list = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.list')!
  expect(await list.handler(undefined, { runtime })).toEqual({ groups: [] })
  db.ensureBotGroupTables()
  expect(await list.handler(undefined, { runtime })).toEqual({ groups: [] })
  expect(slot.loadedBotSubsystems()).toBeNull()
  db.putBotGroup(room)
  const { groups } = await list.handler(undefined, { runtime })
  expect(groups.map((group) => group.id)).toEqual(['release'])
})

it('discovers a legacy room and allocates just one home across overlapping recovery passes', async () => {
  vi.doMock('../../bots/hosts/bot-structured-host', async (load) => ({
    ...(await load<Record<string, unknown>>()),
    requireStructuredHost: async () => ({})
  }))
  const { runtime, db } = await coldRuntime()
  const { loadStoredBotGroups } = await import('../../bots/bot-group-runtime-registry')
  const { migrateBotGroupHomes } = await import('../../bots/bot-group-home-migration')
  db.ensureBotGroupTables()
  const { folder: _folder, folderWorkspaceId: _id, ...fields } = room
  const legacy = { ...fields, anchorSessionId: 'old' }
  db.db.prepare('INSERT INTO bot_groups VALUES (?, ?)').run(room.id, JSON.stringify(legacy))
  const groups = (await loadStoredBotGroups(runtime))!
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  let allocated = 0
  vi.spyOn(runtime.bots, 'createGroupHome').mockImplementation(async () => {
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
  const { loadStoredBotGroups } = await import('../../bots/bot-group-runtime-registry')
  const { botGroupSessionMembershipCurrent } = await import('../../bots/bot-group-session-access')
  db.db.exec(`CREATE TABLE bot_groups (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE bot_group_messages (sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL, record TEXT NOT NULL);
    INSERT INTO bot_group_messages(id, group_id, record) VALUES ('old', 'release', '{')`)
  db.putBotGroup({ ...room, members: [{ botId: 'scout', sessionId }] })
  const pending = mail()
  const deleted = botGroupRoomMailAddress('deleted')
  db.insertMessage({ from: 'peer', to: deleted, subject: 'Answer' })
  await expect(loadStoredBotGroups(runtime)).resolves.toBeNull()
  expect(db.listUnreadBotGroupRoomMail(deleted)).toEqual([])
  expect(unread()).toEqual([pending.id])
  expect(botGroupSessionMembershipCurrent(runtime, sessionId)).toBe(false)
  expect(hosts.lazyBotMailOwner(runtime).mailHeld(sessionId)).toBe(true)
  db.db.exec("DELETE FROM bot_group_messages WHERE id = 'old'")
  expect((await loadStoredBotGroups(runtime))?.store.memberOf(sessionId)?.group.id).toBe('release')
})

it('resumes the first load and room mail when installer staging alone unfreezes ownership', async () => {
  const { runtime, db, slot, address, mail, unread } = await coldRuntime()
  db.ensureBotGroupTables()
  db.putBotGroup(room)
  runtime.windowOwnership.freezeForQuit()
  const pending = mail()
  runtime.notifyMessageArrived(address)
  await slot.loadBotSubsystems()
  expect(unread()).toEqual([pending.id])
  expect(runtime.botChatTreeIndex).toBeNull()
  runtime.windowOwnership.resumeAfterQuitAborted()
  await slot.loadBotSubsystems()
  expect(unread()).toEqual([])
  expect(runtime.botChatTreeIndex).not.toBeNull()
})

it('keeps both recovery and live room mail unread during a quit, then resumes on veto', async () => {
  const { runtime, db, slot, quit, hosts, address, mail, unread } = await coldRuntime()
  await slot.loadBotSubsystems()
  db.ensureBotGroupTables()
  db.putBotGroup(room)
  const stored = mail()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  hosts.restoreBotGroups(runtime, () => true)
  quit.markHostQuitPending()
  runtime.windowOwnership.freezeForQuit()
  await vi.advanceTimersByTimeAsync(0)
  expect(unread()).toEqual([stored.id])
  const live = mail()
  runtime.notifyMessageArrived(address)
  expect(unread()).toEqual([stored.id, live.id])
  quit.clearHostQuitPending()
  runtime.windowOwnership.resumeAfterQuitAborted()
  await vi.advanceTimersByTimeAsync(1)
  expect(unread()).toEqual([])
})

it('does not install hosts or consume in-flight room mail after shutdown commits', async () => {
  const { runtime, slot, quit, address, mail, unread } = await coldRuntime()
  const pending = mail()
  runtime.notifyMessageArrived(address)
  quit.markHostShuttingDown()
  await slot.loadBotSubsystems()
  expect(runtime.botChatTreeIndex).toBeNull()
  expect(unread()).toEqual([pending.id])
  runtime.notifyMessageArrived(address)
  expect(unread()).toEqual([pending.id])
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
  const { deliverTurn } = await import('../../bots/bot-group-delivery')
  const host = Promise.withResolvers<void>()
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockReturnValue(host.promise)
  let current = true
  const recovering = deliverTurn(groups, post, turn, undefined, () => current)
  current = false
  host.reject(new Error('host stopped'))
  await recovering
  expect(groups.store.pendingContext(turn.operationId)).toBe('context')
  expect(groups.store.message(post.id)?.turns[0]?.error).toBeUndefined()
})

it('retires a deleted room’s late reply without depending on a successful import', async () => {
  const { runtime, db, slot, address, mail, unread } = await coldRuntime()
  db.ensureBotGroupTables()
  db.putBotGroup(room)
  db.deleteBotGroup(room.id)
  mail()
  runtime.notifyMessageArrived(address)
  expect(unread()).toEqual([])
  expect(slot.loadedBotSubsystems()).toBeNull()
})

it('retains a saved room’s mail across a rejected import', async () => {
  const { runtime, db, slot, address, mail, unread } = await coldRuntime()
  db.ensureBotGroupTables()
  db.putBotGroup(room)
  const late = mail()
  vi.doMock('../../bots/bot-subsystems', () => {
    throw new Error('transient import failure')
  })
  runtime.notifyMessageArrived(address)
  await expect(slot.loadBotSubsystems()).rejects.toThrow()
  expect(unread()).toEqual([late.id])
  vi.doUnmock('../../bots/bot-subsystems')
  await slot.loadBotSubsystems()
  expect(unread()).toEqual([])
})

it('keeps accepted owner turns pending when shutdown interrupts host installation', async () => {
  const { runtime, slot, quit } = await coldRuntime()
  const groups = (await slot.loadBotSubsystems()).runtimeBotGroups(runtime)
  const bots = ['Bob', 'Eve'].map((name) => makeTestBot({ id: name, name }))
  vi.spyOn(runtime.bots, 'list').mockReturnValue(bots)
  groups.store.put({
    ...room,
    members: bots.map(({ id }) => ({ botId: id, sessionId: `bot-group-member-${id}` }))
  })
  const host = Promise.withResolvers<void>()
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockReturnValue(host.promise)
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
