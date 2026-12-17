import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { botGroupRoomMailAddress } from '../../../shared/bots/bot-group-room-mail'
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

it('discovers a legacy room with no workspace so startup can migrate it', async () => {
  const { runtime, db } = await coldRuntime()
  const { loadStoredBotGroups } = await import('../../bots/bot-group-runtime-registry')
  db.ensureBotGroupTables()
  const legacy = {
    ...room,
    folder: undefined,
    folderWorkspaceId: undefined,
    anchorSessionId: 'old'
  }
  db.db.prepare('INSERT INTO bot_groups VALUES (?, ?)').run(room.id, JSON.stringify(legacy))
  const groups = await loadStoredBotGroups(runtime)
  expect(groups?.store.legacy().map((group) => group.id)).toEqual(['release'])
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

it('retires a deleted room’s late reply on the next successful import', async () => {
  const { runtime, db, slot, address, mail, unread } = await coldRuntime()
  db.ensureBotGroupTables()
  db.putBotGroup(room)
  db.deleteBotGroup(room.id)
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
