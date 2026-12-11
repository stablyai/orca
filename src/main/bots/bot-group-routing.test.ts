import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as z from 'zod'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY
} from '../../shared/orchestration/orchestration-runtime-capabilities'
import {
  BotGroupMessageSchema,
  BotGroupSchema,
  type BotGroup
} from '../../shared/bots/bot-group-schema'
import type { BotGroupAutoRoutingConfig } from '../../shared/bots/bot-group'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionDispatchInput } from '../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { ORCHESTRATION_METHODS } from '../runtime/rpc/methods/orchestration/orchestration'
import { makeTestBot } from './bot.test-fixture'
import { runtimeBotGroups } from './bot-group-runtime'
import { BOT_GROUP_ROUTER_TIMEOUT_MS } from './bot-group-router-turn'

const ROOM = 'release'
const ROUTER = 'bot-group-member-router'
const WRITER = 'bot-group-member-writer'
const SCOUT = 'bot-group-member-scout'
const ROUTE_CONFIG = {
  topicClassification: true,
  recipientSelection: true,
  routerBotId: 'router'
} satisfies BotGroupAutoRoutingConfig
const MEMBERS = [
  { id: 'router', name: 'Router', sessionId: ROUTER },
  { id: 'writer', name: 'Writer', sessionId: WRITER },
  { id: 'scout', name: 'Scout', sessionId: SCOUT }
]
const room: BotGroup = {
  id: ROOM,
  name: 'Release',
  folder: '/work/release',
  folderWorkspaceId: 'release-folder',
  hostId: 'local',
  createdAt: 0,
  revision: 1,
  members: MEMBERS.map(({ id, sessionId }) => ({ botId: id, sessionId })),
  replyMode: { kind: 'mentions' }
}

async function setup(overrides: Partial<BotGroup> = {}, remotePorts?: object) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-group-routing-'))
  const path = join(dir, 'groups.db')
  const paused = new Set<string>()
  const bots = () =>
    MEMBERS.map(({ id, name }) => ({
      id,
      name,
      avatar: null,
      agent: 'codex',
      hostId: 'local',
      paused: paused.has(id)
    }))
  const open = () => {
    const db = new OrchestrationDb(path)
    const ports = {
      getRuntimeId: () => 'routing-test',
      getOrchestrationDb: () => db,
      bots: {
        list: bots,
        assertEnabled() {},
        enabled: () => true,
        roster: async () => [{ id: 'writer', specialty: 'Verifies release artifacts' }]
      },
      notifyBotGroupsChanged() {},
      notifyMessageArrived() {},
      ensureStructuredAgentSessionHost: async () => {},
      ...remotePorts
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This fixture supplies the runtime ports used by group RPCs and delivery.
    const runtime = ports as unknown as OrcaRuntimeService
    return {
      db,
      groups: runtimeBotGroups(runtime),
      dispatcher: new RpcDispatcher({ runtime, methods: BOT_GROUP_METHODS })
    }
  }
  let current = open()
  const events = new Map<string, StructuredAgentSessionEventSink>()
  let router: { send: StructuredAgentSessionDispatchInput; turnId: string } | undefined
  const routedPrompts: string[] = []
  const deliveries: StructuredAgentSessionDispatchInput[] = []
  const rig = await createQueuedMessageTestRig({
    sessionId: ROUTER,
    restartable: true,
    hostDeps: {
      assertQueuedMessageAllowed: (sessionId, operationId) =>
        current.groups.assertQueuedMessageAllowed(sessionId, operationId)
    },
    wrapAdapter: (provider) => ({
      ...provider,
      acquire: (input) => {
        if (input.events) {
          events.set(input.identity.sessionId, input.events)
        }
        return provider.acquire(input)
      },
      dispatch: async (send) => {
        const text = send.body.blocks.find((block) => block.type === 'text')?.text ?? ''
        const turnId = randomUUID()
        if (text.startsWith('Classify this room post')) {
          routedPrompts.push(text)
          router = { send, turnId }
        } else {
          deliveries.push(send)
        }
        return {
          state: 'accepted',
          providerIdentity: {
            provider: 'codex',
            threadId: HOST_TEST_THREAD,
            turnId: `input-${turnId}`,
            ordinal: 0
          }
        }
      }
    })
  })
  setStructuredAgentSessionHost(rig.host)
  onTestFinished(async () => {
    vi.useRealTimers()
    try {
      await eventually(() =>
        expect(current.groups.activeRoutes.size + current.groups.deliveries.size).toBe(0)
      )
    } finally {
      setStructuredAgentSessionHost(null)
      await rig.dispose()
      current.db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
  const attach = async (sessionId: string, workspaceId = HOST_TEST_LOCATION.workspaceId) => {
    expect(
      await rig.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          location: { ...HOST_TEST_LOCATION, workspaceId },
          envelope: {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          }
        })
      )
    ).toMatchObject({ ok: true })
  }
  for (const sessionId of [WRITER, SCOUT]) {
    await attach(sessionId)
  }
  current.groups.store.put({ ...room, ...overrides })
  const call = (method: string, params: Record<string, unknown>) =>
    current.dispatcher.dispatch(
      { id: randomUUID(), authToken: '', method: `bots.groups.${method}`, params },
      { caller: DESKTOP_RPC_CALLER }
    )
  const ok = async (method: string, params: Record<string, unknown>) => {
    const response = await call(method, params)
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
  return {
    get groups() {
      return current.groups
    },
    call,
    paused,
    deliveries,
    routedPrompts,
    rig,
    events,
    attach,
    send: async (text: string, params: Record<string, unknown> = {}) => {
      const result = await ok('send', {
        groupId: ROOM,
        revision: current.groups.store.get(ROOM).revision,
        messageId: randomUUID(),
        text,
        ...params
      })
      return z.object({ message: BotGroupMessageSchema }).parse(result).message
    },
    topic: (id: string, text = 'Release progress', groupId = ROOM) =>
      current.groups.store.append({
        id,
        groupId,
        text,
        createdAt: 0,
        turns: [],
        author: { kind: 'owner' }
      }),
    configure: async (autoRouting: BotGroupAutoRoutingConfig) =>
      z.object({ group: BotGroupSchema }).parse(
        await ok('update', {
          groupId: ROOM,
          revision: current.groups.store.get(ROOM).revision,
          autoRouting
        })
      ).group,
    waitForRouter: async () => {
      await eventually(() => expect(router).toBeDefined())
      return router!
    },
    settle: (id: string) =>
      eventually(() => expect(current.groups.routing.get(id)?.receipt.stage).toBe('done')),
    restart: () => {
      current.db.close()
      current = open()
      current.groups.resumePending()
    }
  }
}

async function finishRouter(
  {
    rig,
    events
  }: { rig: QueuedMessageTestRig; events: Map<string, StructuredAgentSessionEventSink> },
  { send, turnId }: { send: StructuredAgentSessionDispatchInput; turnId: string },
  text: string,
  outcome: 'success' | 'failure' = 'success'
): Promise<void> {
  const identity = { provider: 'codex' as const, threadId: HOST_TEST_THREAD, turnId, ordinal: 0 }
  const result = events.get(ROUTER)!.appendLifecycleBatch!(
    `router-result:${turnId}`,
    [
      {
        kind: 'item',
        identity,
        body: {
          kind: 'turn',
          turnId,
          userItemId: agentJournalSubmissionKey(send.clientMessageId),
          state: 'completed',
          startedAt: HOST_TEST_NOW,
          completedAt: HOST_TEST_NOW + 1,
          outcome
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      },
      {
        kind: 'item',
        identity: { ...identity, ordinal: 1 },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(identity) }
      }
    ],
    { lifecycle: true }
  )
  expect(result).toMatchObject({ accepted: true })
  await rig.host.flushStreamedEvents(ROUTER)
}

it('keeps legacy mention-only rooms and persists owner opt-in settings', async () => {
  const host = await setup()
  const post = await host.send('Anybody there?')
  expect(post.turns).toEqual([])
  expect(host.deliveries).toEqual([])
  expect(host.routedPrompts).toEqual([])
  expect(
    await host.call('update', {
      groupId: ROOM,
      revision: 1,
      autoRouting: { ...ROUTE_CONFIG, routerBotId: 'outside' }
    })
  ).toMatchObject({ ok: false })
  const enabled = await host.configure(ROUTE_CONFIG)
  expect(enabled.autoRouting).toEqual(ROUTE_CONFIG)
  host.restart()
  expect(host.groups.store.get(ROOM).autoRouting).toEqual(ROUTE_CONFIG)
})

it('preserves an explicit reply and multi-bot mentions without a router turn', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const target = host.topic('parent')
  const displayPlacement = { kind: 'attach', messageId: target.id }
  const post = await host.send('@Writer @Scout Share findings', { displayPlacement })
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId).toSorted()).toEqual([SCOUT, WRITER])
  )
  expect(post.displayPlacement).toEqual(displayPlacement)
  expect(post.turns.map(({ botId }) => botId)).toEqual(['writer', 'scout'])
  expect(host.routedPrompts).toEqual([])
})

it('classifies a topic without changing default recipients', async () => {
  const host = await setup({
    autoRouting: { ...ROUTE_CONFIG, recipientSelection: false },
    replyMode: { kind: 'bot', botId: 'writer' }
  })
  const target = host.topic('topic')
  const message = await host.send('Did that finish?')
  expect(message.turns).toEqual([])
  const turn = await host.waitForRouter()
  expect(host.groups.store.message(message.id)?.text).toBe('Did that finish?')
  expect(host.deliveries).toEqual([])
  await finishRouter(
    host,
    turn,
    JSON.stringify({
      topic: 'attach',
      targetMessageId: target.id,
      recipientBotIds: ['scout']
    })
  )
  await host.settle(message.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  expect(host.groups.store.message(message.id)).toMatchObject({
    displayPlacement: { kind: 'attach', messageId: target.id },
    turns: [{ botId: 'writer' }]
  })
})

it('selects exactly one local member and attaches to an identifier match older than the display page', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const older = host.topic('older', 'PR #63817 is shipping the toolbar')
  for (let index = 0; index < 42; index++) {
    host.topic(`topic-${index}`, 'A different release')
  }
  const text = 'Did the checks on PR 63817 finish?'
  const post = await host.send(text)
  expect(await host.send(text, { messageId: post.id })).toEqual(post)
  const turn = await host.waitForRouter()
  expect(host.routedPrompts).toHaveLength(1)
  expect(host.routedPrompts[0]).toContain('PR #63817 is shipping the toolbar')
  expect(host.routedPrompts[0]).toContain('Verifies release artifacts')
  expect(host.deliveries).toEqual([])
  host.groups.store.update(post)
  await finishRouter(
    host,
    turn,
    JSON.stringify({
      topic: 'attach',
      targetMessageId: older.id,
      recipientBotIds: ['writer']
    })
  )
  await host.settle(post.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  const result = host.groups.store.message(post.id)!
  expect(result.displayPlacement).toEqual({ kind: 'attach', messageId: older.id })
  expect(result.rootRequestId).toBeUndefined()
  expect(result.rootSequence).toBeUndefined()
  await finishRouter(
    host,
    turn,
    JSON.stringify({
      topic: 'new',
      recipientBotIds: ['scout']
    })
  )
  await host.send(text, { messageId: post.id })
  await eventually(() =>
    expect(host.groups.activeRoutes.size + host.groups.deliveries.size).toBe(0)
  )
  host.restart()
  const replay = await host.send(text, { messageId: post.id })
  await eventually(() => expect(host.groups.activeRoutes.size).toBe(0))
  expect(replay).toEqual(result)
  expect(host.deliveries.map(({ clientMessageId }) => clientMessageId)).toEqual([
    result.turns[0].operationId
  ])
  expect(host.routedPrompts).toHaveLength(1)
})

it('allows an empty recipient selection while keeping an explicit display target', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG, replyMode: { kind: 'all' } })
  host.topic('target')
  const displayPlacement = { kind: 'attach', messageId: 'target' }
  const post = await host.send('Status only', { displayPlacement })
  await finishRouter(host, await host.waitForRouter(), '{"topic":"new","recipientBotIds":[]}')
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)).toMatchObject({ displayPlacement, turns: [] })
  expect(host.deliveries).toEqual([])
})

it('delivers explicit mentions when the router turn fails', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const post = await host.send('@Writer @Scout Continue the release')
  await finishRouter(host, await host.waitForRouter(), '', 'failure')
  await host.settle(post.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId).toSorted()).toEqual([SCOUT, WRITER])
  )
  expect(host.groups.store.message(post.id)?.displayPlacement).toBeUndefined()
})

it('times out and retains the original topic-only recipient', async () => {
  const host = await setup({
    autoRouting: { ...ROUTE_CONFIG, recipientSelection: false },
    replyMode: { kind: 'bot', botId: 'writer' }
  })
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const post = await host.send('Who has the status?')
  await host.waitForRouter()
  await vi.advanceTimersByTimeAsync(BOT_GROUP_ROUTER_TIMEOUT_MS + 1)
  vi.useRealTimers()
  await host.settle(post.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  expect(host.groups.store.message(post.id)?.displayPlacement).toBeUndefined()
})

it.each([
  ['malformed JSON', 'a line of prose'],
  ['undecided', '{"topic":"undecided","recipientBotIds":["writer"]}'],
  [
    'a cross-room target',
    '{"topic":"attach","targetMessageId":"foreign","recipientBotIds":["writer"]}'
  ],
  [
    'a missing target',
    '{"topic":"attach","targetMessageId":"missing","recipientBotIds":["writer"]}'
  ],
  [
    'an unknown turn',
    '{"topic":"attach","targetMessageId":"target","targetOperationId":"missing","recipientBotIds":["writer"]}'
  ],
  [
    'an ineligible recipient',
    '{"topic":"attach","targetMessageId":"target","recipientBotIds":["foreign-bot"]}'
  ]
])('keeps the post in place without waking an unintended member on %s', async (_reason, answer) => {
  const host = await setup({ autoRouting: ROUTE_CONFIG, replyMode: { kind: 'all' } })
  host.groups.store.put({ ...room, id: 'foreign-room' })
  host.topic('foreign', 'Outside this room', 'foreign-room')
  host.topic('target')
  const post = await host.send('A question without an address')
  await finishRouter(host, await host.waitForRouter(), answer)
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)).toEqual(post)
  expect(host.deliveries).toEqual([])
})

it('rejects a display cycle introduced while the router is deciding', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const target = host.topic('target')
  const post = await host.send('A potential continuation')
  const turn = await host.waitForRouter()
  await host.groups.reparent({
    groupId: ROOM,
    messageId: target.id,
    displayPlacement: { kind: 'attach', messageId: post.id }
  })
  await finishRouter(
    host,
    turn,
    '{"topic":"attach","targetMessageId":"target","recipientBotIds":["writer"]}'
  )
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)).toEqual(post)
  expect(host.deliveries).toEqual([])
})

it('rejects a recipient who left after the router saw the roster', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  host.topic('target')
  const post = await host.send('Check the release')
  const turn = await host.waitForRouter()
  const previous = host.groups.store.get(ROOM)
  host.groups.store.put({
    ...previous,
    revision: 2,
    members: previous.members.filter((member) => member.botId !== 'writer')
  })
  await finishRouter(
    host,
    turn,
    '{"topic":"attach","targetMessageId":"target","recipientBotIds":["writer"]}'
  )
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)).toEqual(post)
  expect(host.deliveries).toEqual([])
})

it('safely falls back when the configured router is paused', async () => {
  const host = await setup({
    autoRouting: { ...ROUTE_CONFIG, recipientSelection: false },
    replyMode: { kind: 'bot', botId: 'writer' }
  })
  host.paused.add('router')
  const post = await host.send('Check progress')
  expect(post.turns.map(({ botId }) => botId)).toEqual(['writer'])
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  expect(host.routedPrompts).toEqual([])
})

it('recovers an interrupted router receipt through the original audience without sending another routing turn', async () => {
  const host = await setup({
    autoRouting: { ...ROUTE_CONFIG, recipientSelection: false },
    replyMode: { kind: 'bot', botId: 'writer' }
  })
  host.topic('target')
  const text = 'Continue my earlier question'
  const post = await host.send(text)
  const old = await host.waitForRouter()
  host.restart()
  await host.settle(post.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  const delivered = await host.send(text, { messageId: post.id })
  expect(delivered.displayPlacement).toBeUndefined()
  expect(host.routedPrompts).toHaveLength(1)
  await finishRouter(
    host,
    old,
    '{"topic":"attach","targetMessageId":"target","recipientBotIds":[]}'
  )
  expect(host.groups.store.message(post.id)).toEqual(delivered)
})

it('resumes the same reserved local operation when the database reopens before native delivery', async () => {
  let onRoomChanged = () => {}
  const host = await setup(
    { autoRouting: ROUTE_CONFIG },
    { notifyBotGroupsChanged: () => onRoomChanged() }
  )
  const text = 'Find the person who can verify this release'
  const post = await host.send(text)
  const turn = await host.waitForRouter()
  const reserved = Promise.withResolvers<string>()
  onRoomChanged = () => {
    const operationId = host.groups.store.message(post.id)?.turns[0]?.operationId
    if (operationId) {
      onRoomChanged = () => {}
      host.restart()
      reserved.resolve(operationId)
    }
  }
  await finishRouter(host, turn, '{"topic":"new","recipientBotIds":["writer"]}')
  const operationId = await reserved.promise
  await eventually(() =>
    expect(
      host.deliveries.map(({ clientMessageId, sessionId }) => ({
        clientMessageId,
        sessionId
      }))
    ).toEqual([{ clientMessageId: operationId, sessionId: WRITER }])
  )
  host.groups.resumePending()
  await host.send(text, { messageId: post.id })
  await eventually(() =>
    expect(host.groups.activeRoutes.size + host.groups.deliveries.size).toBe(0)
  )
  expect(host.deliveries).toHaveLength(1)
  expect(host.routedPrompts).toHaveLength(1)
})

it('reuses the same remote ask after a lost acknowledgement and SQLite reopen', async () => {
  const remoteDb = new OrchestrationDb(':memory:')
  onTestFinished(() => remoteDb.close())
  const remoteRuntime = new OrcaRuntimeService(null)
  remoteRuntime.setOrchestrationDb(remoteDb)
  const homeId = '11111111-1111-4111-8111-111111111111'
  const peerBot = makeTestBot({
    id: 'release-peer',
    name: 'Peer',
    agent: 'codex',
    chatSessionId: homeId
  })
  vi.spyOn(remoteRuntime.bots, 'list').mockReturnValue([peerBot])
  vi.spyOn(remoteRuntime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(remoteRuntime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(remoteRuntime, 'publishStructuredAgentSessionTab').mockResolvedValue()
  vi.spyOn(remoteRuntime, 'notifyMessageArrived').mockImplementation(() => {})
  const remote = new RpcDispatcher({ runtime: remoteRuntime, methods: ORCHESTRATION_METHODS })
  const firstReceived = Promise.withResolvers<void>()
  const replyFirst = Promise.withResolvers<void>()
  onTestFinished(() => {
    replyFirst.resolve()
    vi.restoreAllMocks()
  })
  const peerRequests: unknown[] = []
  const environmentId = 'release-box'
  const callOrchestrationWorkerServer = async (
    _environment: string,
    method: string,
    params: unknown
  ) => {
    if (method === 'status.get') {
      return {
        capabilities: [
          ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY,
          ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY
        ]
      }
    }
    expect(method).toBe('orchestration.peerMailDeliver')
    peerRequests.push(params)
    const response = await remote.dispatch(
      {
        id: randomUUID(),
        authToken: 'test-token',
        method,
        params,
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
      },
      {
        clientKind: 'runtime',
        pairedDeviceId: 'test-device',
        authenticatedCallerFingerprint: 'origin'
      }
    )
    if (peerRequests.length === 1) {
      firstReceived.resolve()
      await replyFirst.promise
    }
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
  const host = await setup(
    {
      autoRouting: ROUTE_CONFIG,
      remoteMembers: [
        {
          botId: peerBot.id,
          name: peerBot.name,
          avatar: null,
          agent: peerBot.agent,
          environmentId,
          chatSessionId: homeId,
          joinedAfter: 0,
          computer: 'Release box'
        }
      ]
    },
    {
      readMachineName: () => 'Local machine',
      resolveOrchestrationWorkerServer: async () => ({
        environmentId,
        name: 'Release box',
        homePeerFingerprint: 'origin',
        peerFingerprint: 'peer'
      }),
      callOrchestrationWorkerServer,
      ensureOrchestrationPeerMailRelay() {}
    }
  )
  await host.attach(homeId, folderWorkspaceKey(peerBot.folderWorkspaceId))
  const text = 'Who can verify the remote release?'
  const post = await host.send(text)
  expect(post.remoteAsks).toEqual([])
  const turn = await host.waitForRouter()
  expect(peerRequests).toEqual([])
  await finishRouter(
    host,
    turn,
    '{"topic":"new","recipientBotIds":["remote:release-box:release-peer"]}'
  )
  await firstReceived.promise
  const [ask] = host.groups.store.message(post.id)?.remoteAsks ?? []
  expect(remoteDb.getMessageById(ask.requestId)?.to_handle).toBe(`orca_session_id:${homeId}`)
  host.restart()
  await host.settle(post.id)
  replyFirst.resolve()
  expect(peerRequests).toHaveLength(2)
  expect(peerRequests[1]).toEqual(peerRequests[0])
  expect(host.groups.store.message(post.id)).toMatchObject({
    displayPlacement: { kind: 'root' },
    remoteAsks: [{ requestId: ask.requestId, botId: 'release-peer', state: 'sent' }]
  })
  expect(remoteDb.getInbox(10).filter((message) => message.id === ask.requestId)).toHaveLength(1)
  expect(host.deliveries).toEqual([])
  expect(host.routedPrompts).toHaveLength(1)
})
