import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotGroupRuntime, runtimeBotGroups } from './bot-group-runtime'
import { botGroupRoomChat, sendBotGroupAutomationRun } from './bot-group-automation-run'
import { repairBotGroupMembers } from './bot-group-agent-repair'
import { runRetirementAwareGroupOperation } from './bot-group-retiring'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { assertBotGroupSessionAgent } from './bot-group-session-access'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'

const rig = vi.hoisted(
  (): {
    providers: Map<string, string>
    closed: string[]
    sends: string[]
    failWrites: boolean
    pendingClose: Promise<boolean> | null
  } => ({
    providers: new Map<string, string>(),
    closed: new Array<string>(),
    sends: new Array<string>(),
    failWrites: false,
    pendingClose: null
  })
)
vi.mock('../runtime/orchestration/turn-delivery/send-agent-turn', () => ({
  sendAgentTurn: async (input: { sessionId: string }) => {
    rig.sends.push(input.sessionId)
    return { kind: 'sent' }
  }
}))
vi.mock(
  '../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (load) => ({
    ...(await load<Record<string, unknown>>()),
    getStructuredAgentSessionHost: () => ({
      deps: { store: { getConversation: (id: string) => ({ provider: rig.providers.get(id) }) } },
      publishBackgroundTasks: () => {}
    })
  })
)
vi.mock('./bot-chat-session', () => ({
  startBotSession: async (
    _runtime: unknown,
    bot: { agent: string },
    options: { sessionId: string }
  ) => {
    rig.providers.set(options.sessionId, bot.agent)
    return options.sessionId
  },
  requireStructuredHost: async () => ({
    flushStreamedEvents: async () => true,
    reads: {
      captureStreamedEventWrites: () => async () => {
        if (rig.failWrites) {
          throw new Error('journal writes failed')
        }
      }
    },
    setUserConversationName: async () => {},
    deps: {
      store: {
        getConversation: (id: string) => ({ provider: rig.providers.get(id) }),
        requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
      }
    },
    journalReads: async () => ({
      operationWindow: async () => ({ snapshot: { items: [], submissions: [] } }),
      operationSent: async () => false
    })
  })
}))
vi.mock('./bot-mail-chat', () => ({
  closeMemberChat: async (_runtime: unknown, member: { sessionId: string }) => {
    rig.closed.push(member.sessionId)
  }
}))
vi.mock('../runtime/agent-session/lifecycle/structured-agent-session-close', () => ({
  closeStructuredAgentSessionChild: async (sessionId: string) =>
    sessionId === 'bot-group-member-pending' && rig.pendingClose
      ? { stopped: false, closeAttempted: true, whenStartEnds: rig.pendingClose }
      : { stopped: true, closeAttempted: true }
}))

it('releases the group queue while a cancelled start is still acquiring', async () => {
  const db = new OrchestrationDb(':memory:')
  rig.providers.clear()
  rig.providers.set('bot-group-member-pending', 'claude')
  rig.providers.set('bot-group-member-other', 'claude')
  let release = (_stopped: boolean) => {}
  rig.pendingClose = new Promise<boolean>((resolve) => {
    release = resolve
  })
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test provides the ports used by repair.
    const runtime = {
      getOrchestrationDb: () => db,
      bots: { list: () => [{ id: 'bot', agent: 'codex' }] },
      notifyBotGroupsChanged: () => {}
    } as unknown as OrcaRuntimeService
    const groups = runtimeBotGroups(runtime)
    groups.store.put({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [{ botId: 'bot', sessionId: 'bot-group-member-pending', agent: 'claude' }],
      replyMode: { kind: 'all' }
    })
    groups.store.put({
      ...groups.store.get('room'),
      id: 'other-room',
      members: [{ botId: 'bot', sessionId: 'bot-group-member-other', agent: 'claude' }]
    })
    const repair = groups.repairBot('bot')
    await vi.waitFor(() => expect(groups.store.get('room').members[0].retiring).toBe(true))
    await vi.waitFor(() => expect(groups.store.get('other-room').members[0].agent).toBe('codex'))
    await expect(
      runKeyedSerializedOperation(groups.queues, 'room', async () => 'progress')
    ).resolves.toBe('progress')
    expect(() => assertBotGroupSessionAgent(runtime, 'bot-group-member-pending')).toThrow()
    release(true)
    await repair
    expect(groups.store.get('room').members[0].agent).toBe('codex')
  } finally {
    release(false)
    rig.pendingClose = null
    db.close()
  }
})

it('repairs persisted room and thread sessions while preserving history and automation targets', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-group-agent-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  rig.providers.clear()
  rig.closed.length = 0
  rig.sends.length = 0
  rig.failWrites = false
  rig.providers.set('bot-group-member-old', 'claude')
  rig.providers.set('bot-group-member-thread-old', 'claude')
  try {
    const bot = {
      id: 'bot-0',
      name: 'Scout',
      agent: 'codex',
      hostId: 'local',
      avatar: null,
      launch: { model: 'first' }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies the runtime ports used by group persistence.
    const runtime = {
      getOrchestrationDb: () => db,
      bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
      notifyBotGroupsChanged: () => {}
    } as unknown as OrcaRuntimeService
    const groups = runtimeBotGroups(runtime)
    groups.store.put({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: '/work/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [{ botId: bot.id, sessionId: 'bot-group-member-old' }],
      threads: [
        {
          id: 'thread',
          createdAt: 0,
          members: [{ botId: bot.id, sessionId: 'bot-group-member-thread-old' }]
        }
      ],
      replyMode: { kind: 'all' }
    })
    groups.store.append(
      {
        id: 'message',
        groupId: 'room',
        author: { kind: 'owner' },
        text: 'Keep this',
        createdAt: 1,
        turns: [
          {
            botId: bot.id,
            botName: bot.name,
            avatar: null,
            agent: 'claude',
            sessionId: 'bot-group-member-old',
            operationId: 'turn'
          }
        ]
      },
      new Map([['turn', 'queued context']])
    )
    expect(groups.store.pending()).toHaveLength(1)
    expect(() => assertBotGroupSessionAgent(runtime, 'bot-group-member-old')).toThrow(
      'does not match the bot agent'
    )
    const room = await runRetirementAwareGroupOperation(groups, 'room', () =>
      repairBotGroupMembers(groups, 'room')
    )
    const session = room.members[0].sessionId
    const threadSession = room.threads![0].members[0].sessionId
    expect(rig.providers.get(session)).toBe('codex')
    expect(rig.providers.get(threadSession)).toBe('codex')
    expect(() => assertBotGroupSessionAgent(runtime, session)).not.toThrow()
    expect(room.formerSessionIds).toContain('bot-group-member-old')
    expect(room.threads![0].formerSessionIds).toContain('bot-group-member-thread-old')
    expect(rig.closed).toEqual(
      expect.arrayContaining(['bot-group-member-old', 'bot-group-member-thread-old'])
    )
    expect(groups.store.message('message')?.text).toBe('Keep this')
    expect(groups.store.message('message')?.turns[0].revoked).toBe(true)
    expect(groups.store.message('message')?.turns[0].frozenItems).toEqual([])
    expect(groups.store.pending()).toHaveLength(0)
    expect(botGroupRoomChat(groups, bot, 'bot-group-member-old')?.sessionId).toBe(session)
    expect(botGroupRoomChat(groups, bot, 'bot-group-member-thread-old')?.sessionId).toBe(
      threadSession
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot supplies the fields used by group automation.
    const run = await sendBotGroupAutomationRun(groups, bot as never, 'bot-group-member-old', 'Run')
    expect(run.sessionId).toBe(session)
    expect(rig.sends).toEqual([session])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot supplies the fields used by turn reservation.
    const { turns } = await reserveGroupTurns(groups, room, undefined, [bot] as never, [bot.id])
    expect(turns[0]).toMatchObject({ sessionId: session, agent: 'codex' })
    bot.launch.model = 'second'
    const again = await runRetirementAwareGroupOperation(groups, 'room', () =>
      repairBotGroupMembers(groups, 'room')
    )
    expect(again.members[0].sessionId).toBe(session)
    const roomMessages = groups.store.roomMessages.bind(groups.store)
    const racingRead = vi.spyOn(groups.store, 'roomMessages').mockImplementationOnce((...args) => {
      bot.agent = 'antigravity'
      return roomMessages(...args)
    })
    const racedId = '8c270fcc-830a-44ce-b641-22758c3ba090'
    await expect(
      groups.send({ groupId: 'room', revision: again.revision, messageId: racedId, text: 'Race' })
    ).rejects.toThrow('does not match the bot agent')
    expect(groups.store.message(racedId)).toBeNull()
    racingRead.mockRestore()
    bot.agent = 'antigravity'
    const sent = await groups.send({
      groupId: 'room',
      revision: again.revision,
      messageId: '8c270fcc-830a-44ce-b641-22758c3ba091',
      text: 'New provider'
    })
    const switchedAgain = groups.store.get('room')
    expect(botGroupRoomChat(groups, bot, 'bot-group-member-old')?.sessionId).toBe(
      switchedAgain.members[0].sessionId
    )
    expect(rig.providers.get(switchedAgain.members[0].sessionId)).toBe('antigravity')
    expect(sent.turns[0]).toMatchObject({
      agent: 'antigravity',
      sessionId: switchedAgain.members[0].sessionId
    })
    await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
    expect(rig.sends).toEqual([session, switchedAgain.members[0].sessionId])
    expect(botGroupRoomChat(groups, { id: 'another-bot' }, 'bot-group-member-old')).toBeNull()
    groups.store.put({
      ...switchedAgain,
      members: [{ botId: bot.id, sessionId: 'bot-group-member-rejoined', agent: 'antigravity' }],
      threads: []
    })
    expect(botGroupRoomChat(groups, bot, 'bot-group-member-old')).toBeNull()
    expect(botGroupRoomChat(groups, bot, 'bot-group-member-thread-old')).toBeNull()
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('refuses to freeze unverified history after a failed sink is gone', async () => {
  const db = new OrchestrationDb(':memory:')
  rig.providers.clear()
  rig.providers.set('bot-group-member-failed', 'claude')
  rig.failWrites = true
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test supplies the runtime ports used by group repair.
    const runtime = {
      getOrchestrationDb: () => db,
      bots: { list: () => [{ id: 'bot', agent: 'codex' }] },
      notifyBotGroupsChanged: () => {}
    } as unknown as OrcaRuntimeService
    const groups = runtimeBotGroups(runtime)
    groups.store.put({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [{ botId: 'bot', sessionId: 'bot-group-member-failed', agent: 'claude' }],
      replyMode: { kind: 'all' }
    })
    await expect(
      runRetirementAwareGroupOperation(groups, 'room', () => repairBotGroupMembers(groups, 'room'))
    ).rejects.toThrow('journal writes failed')
    expect(groups.store.get('room').members[0]).toMatchObject({
      sessionId: 'bot-group-member-failed',
      retiring: true,
      retirementFailureTracked: true
    })
    const restarted = new BotGroupRuntime(runtime)
    await expect(
      runRetirementAwareGroupOperation(restarted, 'room', () =>
        repairBotGroupMembers(restarted, 'room')
      )
    ).rejects.toThrow('journal writes failed')
    expect(groups.store.get('room').members[0].retiring).toBe(true)
  } finally {
    rig.failWrites = false
    db.close()
  }
})

it('resumes a clean retirement after restarting before verification', async () => {
  const db = new OrchestrationDb(':memory:')
  rig.providers.clear()
  rig.providers.set('bot-group-member-restart', 'claude')
  rig.failWrites = false
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this runtime supplies the group repair ports.
    const runtime = {
      getOrchestrationDb: () => db,
      bots: {
        assertEnabled: () => {},
        enabled: () => true,
        list: () => [{ id: 'bot', name: 'Bot', agent: 'codex', hostId: 'local', avatar: null }]
      },
      notifyBotGroupsChanged: () => {}
    } as unknown as OrcaRuntimeService
    const groups = new BotGroupRuntime(runtime)
    groups.store.put({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [
        {
          botId: 'bot',
          sessionId: 'bot-group-member-restart',
          agent: 'claude',
          retiring: true,
          retirementFailureTracked: true
        }
      ],
      replyMode: { kind: 'all' }
    })
    const repaired = await runRetirementAwareGroupOperation(groups, 'room', () =>
      repairBotGroupMembers(groups, 'room')
    )
    expect(repaired.members[0].agent).toBe('codex')
    const sent = await groups.send({
      groupId: 'room',
      revision: repaired.revision,
      messageId: '8c270fcc-830a-44ce-b641-22758c3ba092',
      text: 'After restart'
    })
    expect(sent.turns[0].sessionId).toBe(repaired.members[0].sessionId)
    await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  } finally {
    db.close()
  }
})

it('restores an uncommitted removal after restart while preserving independent retirement', async () => {
  const db = new OrchestrationDb(':memory:')
  rig.providers.clear()
  rig.providers.set('bot-group-member-remove', 'codex')
  rig.providers.set('bot-group-member-independent', 'claude')
  rig.providers.set('bot-group-member-other', 'codex')
  const bots = [
    { id: 'bot', name: 'Bot', agent: 'codex', hostId: 'local', avatar: null },
    { id: 'other', name: 'Other', agent: 'codex', hostId: 'local', avatar: null }
  ]
  let releaseHome = () => {}
  let homeStarted = () => {}
  const homeGate = new Promise<void>((resolve) => {
    releaseHome = resolve
  })
  const homeEntered = new Promise<void>((resolve) => {
    homeStarted = resolve
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these ports cover removal and sending.
  const runtime = {
    getOrchestrationDb: () => db,
    bots: {
      assertEnabled: () => {},
      enabled: () => true,
      list: () => bots,
      createGroupHome: async () => {
        homeStarted()
        await homeGate
        return { folder: '/new', folderWorkspaceId: 'folder:new' }
      }
    },
    deleteFolderWorkspace: async () => {},
    notifyBotGroupsChanged: () => {}
  } as unknown as OrcaRuntimeService
  try {
    const groups = new BotGroupRuntime(runtime)
    groups.store.put({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [
        { botId: 'bot', sessionId: 'bot-group-member-remove', agent: 'codex' },
        { botId: 'other', sessionId: 'bot-group-member-other', agent: 'codex' }
      ],
      threads: [
        {
          id: 'thread',
          createdAt: 0,
          members: [
            {
              botId: 'bot',
              sessionId: 'bot-group-member-independent',
              agent: 'claude',
              retiring: true,
              retirementFailureTracked: true
            }
          ]
        }
      ],
      replyMode: { kind: 'all' }
    })
    const creating = groups.create({ name: 'New room', botIds: ['bot'] })
    await homeEntered
    const rollbackRemoval = await groups.removeBot('bot')
    releaseHome()
    await expect(creating).rejects.toThrow()
    await expect(groups.create({ name: 'New room', botIds: ['bot'] })).rejects.toThrow()
    await expect(groups.newThread('room')).rejects.toThrow()
    expect(groups.store.list()).toHaveLength(1)
    expect(groups.store.get('room').threads).toHaveLength(1)
    // A restarted process has the same persistent database but no in-flight deletion.
    const restartedRuntime = Object.assign(Object.create(Object.getPrototypeOf(runtime)), runtime)
    const restarted = new BotGroupRuntime(restartedRuntime)
    rig.failWrites = true
    await expect(
      runRetirementAwareGroupOperation(restarted, 'room', () =>
        repairBotGroupMembers(restarted, 'room')
      )
    ).rejects.toThrow('journal writes failed')
    expect(restarted.store.get('room').threads![0].members[0]).toMatchObject({
      sessionId: 'bot-group-member-independent',
      retiring: true,
      retirementFailureTracked: true
    })
    expect(restarted.store.get('room').threads![0].members[0].retirementRemoval).toBeUndefined()
    rig.failWrites = false
    const recovered = new BotGroupRuntime(restartedRuntime)
    const result = await recovered.send({
      groupId: 'room',
      revision: 1,
      messageId: '8c270fcc-830a-44ce-b641-22758c3ba093',
      text: 'After interrupted deletion'
    })
    expect(result.turns.map((turn) => turn.botId)).toEqual(['bot', 'other'])
    expect(recovered.store.get('room').members[0]).toEqual({
      botId: 'bot',
      sessionId: 'bot-group-member-remove',
      agent: 'codex'
    })
    const thread = recovered.store.get('room').threads![0].members[0]
    expect(thread.agent).toBe('codex')
    expect(thread.sessionId).not.toBe('bot-group-member-independent')
    expect(recovered.store.get('room').threads![0].formerSessionIds).toContain(
      'bot-group-member-independent'
    )
    await vi.waitFor(() => expect(recovered.deliveries.size).toBe(0))
    await rollbackRemoval(false)

    groups.store.put({
      ...groups.store.get('room'),
      members: [
        { botId: 'bot', sessionId: 'bot-group-member-remove', agent: 'codex' },
        { botId: 'other', sessionId: 'bot-group-member-other', agent: 'codex' }
      ],
      threads: []
    })
    const finishOther = await groups.removeBot('other')
    const finishBot = await groups.removeBot('bot')
    bots.splice(1, 1)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await finishOther()
    await runKeyedSerializedOperation(groups.queues, 'room', async () => {})
    expect(groups.store.get('room').members).toHaveLength(2)
    await finishBot(false)
    await vi.waitFor(() =>
      expect(groups.store.get('room').members.map((member) => member.botId)).toEqual(['bot'])
    )
    warning.mockRestore()
  } finally {
    releaseHome()
    rig.failWrites = false
    db.close()
  }
})
