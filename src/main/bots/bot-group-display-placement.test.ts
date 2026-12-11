import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import * as z from 'zod'
import { BotGroupMessageSchema, type BotGroup } from '../../shared/bots/bot-group-schema'
import type { BotGroupDisplayPlacement } from '../../shared/bots/bot-group-display-placement'
import {
  readBotGroupTranscript,
  reduceBotGroupTranscript
} from '../../shared/bots/bot-group-transcript'
import { BotGroupSchema } from '../../shared/bots/bot-group-record-schema'
import { buildBotGroupThreadForest } from '../../shared/bots/bot-group-thread-tree'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionDispatchInput } from '../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import {
  installAgentSessionAttachments,
  stopAgentSessionAttachments
} from '../runtime/agent-session/installation/structured-agent-session-attachment-wiring'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE } from '../runtime/rpc/callers/rpc-caller-scope'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatch/dispatcher-stream-options'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { runtimeBotGroups } from './bot-group-runtime'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import { isGroupTurnStopped } from './bot-group-stopped-turn'
import { remoteVisibleHistory } from './bot-group-remote-question'

const ROOM = 'release'
const SCOUT = 'bot-group-member-scout'
const WRITER = 'bot-group-member-writer'
const room: BotGroup = {
  id: ROOM,
  name: 'Release',
  folder: '/work/release',
  folderWorkspaceId: 'release-folder',
  hostId: 'local',
  revision: 1,
  createdAt: 0,
  members: [
    { botId: 'scout', sessionId: SCOUT },
    { botId: 'writer', sessionId: WRITER }
  ],
  replyMode: { kind: 'mentions' }
}
const bots = [
  { id: 'scout', name: 'Scout', avatar: null, agent: 'claude', hostId: 'local', paused: false },
  { id: 'writer', name: 'Writer', avatar: null, agent: 'claude', hostId: 'local', paused: false }
]

function openRoom(database: string | OrchestrationDb) {
  const db = typeof database === 'string' ? new OrchestrationDb(database) : database
  const ports = {
    getRuntimeId: () => 'placement-test',
    getOrchestrationDb: () => db,
    bots: { list: () => bots, assertEnabled() {}, enabled: () => true },
    notifyBotGroupsChanged() {},
    notifyMessageArrived() {},
    ensureStructuredAgentSessionHost: async () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This test's dispatch and room operations only call the runtime ports above.
  const runtime = ports as unknown as OrcaRuntimeService
  const groups = runtimeBotGroups(runtime)
  const dispatcher = new RpcDispatcher({ runtime, methods: BOT_GROUP_METHODS })
  const call = (
    method: string,
    params: Record<string, unknown>,
    options: RpcDispatchStreamingOptions = {},
    agentSessionId?: string
  ) =>
    dispatcher.dispatch(
      {
        id: randomUUID(),
        authToken: '',
        method: `bots.groups.${method}`,
        params,
        ...(agentSessionId ? { orchestrationCompatibilityEvidence: { agentSessionId } } : {})
      },
      { caller: DESKTOP_RPC_CALLER, callerScope: OWNER_RPC_CALLER_SCOPE, ...options }
    )
  const ok = async (...args: Parameters<typeof call>) => {
    const response = await call(...args)
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
  const send = async (text: string, input: Record<string, unknown> = {}) => {
    const result = await ok('send', {
      groupId: ROOM,
      revision: groups.store.get(ROOM).revision,
      messageId: randomUUID(),
      text,
      ...input
    })
    return z.object({ message: BotGroupMessageSchema }).parse(result).message
  }
  const read = async (overrides: Record<string, unknown> = {}) =>
    z
      .object({
        group: BotGroupSchema,
        messages: z.array(BotGroupMessageSchema),
        hasEarlier: z.boolean(),
        replyCursor: z.number().optional()
      })
      .parse(await ok('read', { groupId: ROOM, ...overrides }))
  const move = (messageId: string, displayPlacement: BotGroupDisplayPlacement) =>
    ok('reparent', { groupId: ROOM, messageId, displayPlacement })
  return { db, groups, call, ok, send, read, move }
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-display-placement-'))
  const path = join(dir, 'orca.db')
  let database: OrchestrationDb | undefined
  let disposeRig: (() => Promise<void>) | undefined
  const closeDatabase = () => {
    const db = database
    database = undefined
    db?.close()
  }
  onTestFinished(async () => {
    try {
      await disposeRig?.()
    } finally {
      try {
        closeDatabase()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })
  database = new OrchestrationDb(path)
  const fixture = openRoom(database)
  fixture.groups.store.put(room)
  const dispatched: StructuredAgentSessionDispatchInput[] = []
  const writerProviderSessionId = randomUUID()
  const rig = await createQueuedMessageTestRig({
    sessionId: SCOUT,
    agent: 'claude',
    restartable: true,
    hostDeps: {
      assertQueuedMessageAllowed: (sessionId, messageId) =>
        fixture.groups.assertQueuedMessageAllowed(sessionId, messageId)
    },
    wrapAdapter: (provider) => ({
      ...provider,
      dispatch: async (input) => {
        dispatched.push(input)
        return {
          state: 'accepted',
          providerIdentity: {
            provider: 'claude',
            sessionId: input.sessionId === SCOUT ? HOST_TEST_THREAD : writerProviderSessionId,
            uuid: randomUUID()
          }
        }
      }
    })
  })
  disposeRig = async () => {
    try {
      if (database) {
        await eventually(() => expect(fixture.groups.deliveries.size).toBe(0))
      }
    } finally {
      stopAgentSessionAttachments()
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  }
  setStructuredAgentSessionHost(rig.host)
  expect(
    await rig.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: WRITER,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        provider: 'claude',
        agent: 'claude',
        providerHandle: { kind: 'claude', sessionId: writerProviderSessionId, leafUuid: null },
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
      })
    )
  ).toMatchObject({ ok: true })

  const delivered = async (operationId: string) => {
    await eventually(() => {
      expect(dispatched.find((entry) => entry.clientMessageId === operationId)).toBeDefined()
    })
    return dispatched.find((entry) => entry.clientMessageId === operationId)!.body
  }
  return { ...fixture, path, rig, delivered, closeDatabase }
}

it('persists an exact second-turn reply through a database reopen and the forty-message page', async () => {
  const { send, groups, path, delivered, closeDatabase } = await setup()
  const parent = await send('@Scout @Writer Review the checklist')
  expect(parent.turns.map(({ botId }) => botId)).toEqual(['scout', 'writer'])
  const [first, second] = parent.turns
  await Promise.all([delivered(first.operationId), delivered(second.operationId)])

  const displayPlacement = {
    kind: 'attach' as const,
    messageId: parent.id,
    operationId: second.operationId
  }
  const child = await send('A follow-up for the second answer', { displayPlacement })
  expect(child).toMatchObject({ displayPlacement, sequence: 2 })
  expect(child.rootRequestId).toBeUndefined()
  expect(child.rootSequence).toBeUndefined()
  for (let index = 0; index < 39; index++) {
    groups.store.append({
      groupId: ROOM,
      id: `later-${index}`,
      author: { kind: 'owner' },
      createdAt: index,
      text: 'Another topic',
      turns: []
    })
  }

  await eventually(() => expect(groups.store.pending()).toEqual([]))
  closeDatabase()
  const reopened = openRoom(path)
  onTestFinished(() => reopened.db.close())
  const page = await reopened.read()
  expect(page.hasEarlier).toBe(true)
  expect(page.messages).toHaveLength(40)
  expect(page.messages[0]).toEqual(child)
  expect(buildBotGroupThreadForest(page.messages)[0]).toMatchObject({
    kind: 'missing-parent',
    messageId: parent.id,
    children: [{ id: child.id }]
  })
  const earlier = await reopened.read({ beforeSequence: child.sequence })
  expect(buildBotGroupThreadForest([...earlier.messages, ...page.messages])[0]).toMatchObject({
    id: parent.id,
    children: [
      { id: `turn:${first.operationId}`, children: [] },
      { id: `turn:${second.operationId}`, children: [{ id: child.id }] }
    ]
  })
})

it('keeps a fresh request active after a move and hands off its original words and image', async () => {
  const { groups, send, move, ok, delivered, rig } = await setup()
  const older = await send('@Scout Old release question')
  await delivered(older.turns[0].operationId)
  await ok('stop', { groupId: ROOM })
  expect(isGroupTurnStopped(groups, older, older.turns[0])).toBe(true)

  installAgentSessionAttachments({
    stateDirectory: rig.root,
    store: rig.store,
    journalDatabase: rig.host.deps.journalDatabase!,
    logger: rig.host.deps.logger
  })
  const image = await getAgentSessionAttachmentStore()!.storeFile(
    'release.png',
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZE8AAAAASUVORK5CYII=',
      'base64'
    )
  )
  const words = '@Scout Verify the new screenshot'
  const fresh = await send(words, { images: [image] })
  const displayPlacement = { kind: 'attach' as const, messageId: older.id }
  await move(fresh.id, displayPlacement)
  const moved = groups.store.message(fresh.id)!
  expect(moved).toEqual({ ...fresh, displayPlacement })
  expect(isGroupTurnStopped(groups, moved, moved.turns[0])).toBe(false)
  groups.assertQueuedMessageAllowed(SCOUT, moved.turns[0].operationId)
  await delivered(moved.turns[0].operationId)

  await handOffGroupMentions(groups, moved, moved.turns[0], {
    full: '@Writer Please cross-check',
    saved: '@Writer Please cross-check'
  })
  const handoff = groups.store.message(`handoff:${moved.turns[0].operationId}:writer`)!
  expect(handoff).toMatchObject({ rootRequestId: fresh.id, rootSequence: fresh.sequence })
  const body = await delivered(handoff.turns[0].operationId)
  expect(body.blocks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'text',
        text: expect.stringMatching(/Verify the new screenshot$/)
      }),
      expect.objectContaining({ type: 'image-ref', path: image })
    ])
  )
  expect(isGroupTurnStopped(groups, older, older.turns[0])).toBe(true)
})

it('keeps late worker receipts separate from the stopped request when moved', async () => {
  const { groups, db, send, move, ok, delivered } = await setup()
  const older = await send('@Scout Check the release')
  const [{ operationId }] = older.turns
  await delivered(operationId)
  const run = db.createRun({
    objective: 'Check the release',
    coordinatorHandle: 'fixture',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const worker = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskSpec: 'Check',
    taskRunId: run.id,
    startOptions: {}
  }).dispatch.id
  await groups.recordWorker(Promise.resolve(operationId), worker)
  await ok('stop', { groupId: ROOM })
  const receipt = db.insertMessage({
    runId: run.id,
    from: `dispatch:${worker}`,
    to: `orca_session_id:${SCOUT}`,
    type: 'worker_done',
    subject: 'Check completed'
  })
  const lateOperation = hostTestOperationId()
  groups.reserveMailTurn({
    sessionId: SCOUT,
    dispatchId: null,
    operationId: lateOperation,
    expectedRuntimeFence: 1,
    stillOwed: () => true,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [],
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: `orca_session_id:${SCOUT}`,
          dispatchId: null,
          messages: [{ messageId: receipt.id, runId: run.id, from: `dispatch:${worker}` }]
        }
      }
    }
  })
  const report = groups.store.operationMessage(lateOperation)!
  expect(report).toMatchObject({ fromReports: true, id: `mail:${SCOUT}:${receipt.id}` })
  const displayPlacement = { kind: 'attach' as const, messageId: older.id, operationId }
  await move(report.id, displayPlacement)
  const moved = groups.store.operationMessage(lateOperation)!
  expect(moved).toEqual({ ...report, displayPlacement })
  expect(moved.rootRequestId).toBeUndefined()
  expect(moved.rootSequence).toBeUndefined()
  expect(isGroupTurnStopped(groups, moved, moved.turns[0])).toBe(false)
  expect(isGroupTurnStopped(groups, older, older.turns[0])).toBe(true)
  expect(groups.store.operationMessage(operationId)?.turns[0].workerDispatchIds).toEqual([worker])
  expect(groups.narrowMailBatch(SCOUT, [receipt]).messages.map(({ id }) => id)).toEqual([
    receipt.id
  ])
})

it('keeps the causal remote history window when a continuation changes display parents', async () => {
  const { groups, send, move } = await setup()
  const old = await send('Topic predating remote pairing')
  const included = groups.store.append({
    groupId: ROOM,
    id: 'eligible',
    text: 'Visible post',
    createdAt: 0,
    author: { kind: 'owner' },
    remoteAsks: [],
    turns: []
  })
  const follow = groups.store.append({
    groupId: ROOM,
    id: 'follow-up',
    text: 'Visible follow-up',
    createdAt: 0,
    author: { kind: 'bot', id: 'scout', name: 'Scout' },
    turns: [],
    rootRequestId: included.id,
    rootSequence: included.sequence
  })
  const displayPlacement = { kind: 'attach' as const, messageId: old.id }
  await move(follow.id, displayPlacement)
  groups.store.update(follow)
  expect(groups.store.message(follow.id)).toEqual({ ...follow, displayPlacement })
  expect(
    remoteVisibleHistory(groups.store.roomMessages(ROOM, undefined), { joinedAfter: 0 }).map(
      ({ id }) => id
    )
  ).toEqual(['eligible', 'follow-up'])
})

it('rejects invalid send and reparent targets, serializes competing moves, and replays safe operations', async () => {
  const { groups, call, ok, send, move, read } = await setup()
  groups.store.put({
    ...room,
    threads: [{ id: 'thread', title: 'Thread', members: room.members, createdAt: 0 }]
  })
  groups.store.put({ ...room, id: 'other' })
  const a = await send('Topic A')
  const b = await send('Topic B')
  const otherThread = await send('Thread topic', { threadId: 'thread' })
  const otherGroup = await send('Other group topic', { groupId: 'other' })
  const reject = async (method: string, input: Record<string, unknown>, message: RegExp) => {
    const result = await call(method, { groupId: ROOM, messageId: a.id, ...input })
    expect(result).toMatchObject({ ok: false, error: { message } })
  }
  const attach = (messageId: string, operationId?: string) => ({
    kind: 'attach',
    messageId,
    operationId
  })
  for (const target of [otherThread.id, otherGroup.id, 'missing']) {
    await reject(
      'reparent',
      { displayPlacement: attach(target) },
      /existing message in the same room/
    )
  }
  await reject(
    'reparent',
    { threadId: 'thread', displayPlacement: { kind: 'root' } },
    /message to move must exist/
  )
  await reject('reparent', { displayPlacement: attach(a.id) }, /cannot be attached to itself/)
  await reject('reparent', { displayPlacement: attach(b.id, 'invalid') }, /does not have that turn/)
  await reject(
    'send',
    {
      revision: 1,
      messageId: randomUUID(),
      text: 'Invalid reply',
      displayPlacement: attach(b.id, 'invalid')
    },
    /does not have that turn/
  )
  await reject(
    'send',
    {
      revision: 1,
      messageId: randomUUID(),
      text: 'Wrong room',
      displayPlacement: attach(otherThread.id)
    },
    /existing message in the same room/
  )
  expect((await read()).messages.map(({ id }) => id)).toEqual([a.id, b.id])

  const [first, second] = await Promise.allSettled([
    move(a.id, { kind: 'attach', messageId: b.id }),
    move(b.id, { kind: 'attach', messageId: a.id })
  ])
  expect(first).toEqual({ status: 'fulfilled', value: { ok: true } })
  expect(second).toMatchObject({
    status: 'rejected',
    reason: expect.objectContaining({ message: expect.stringMatching(/display cycle/) })
  })
  await move(a.id, { kind: 'attach', messageId: b.id })
  await move(a.id, { kind: 'root' })
  await move(a.id, { kind: 'root' })
  await ok('send', { groupId: ROOM, revision: 1, messageId: a.id, text: a.text })
  expect((await read()).messages.map(({ id, displayPlacement }) => [id, displayPlacement])).toEqual(
    [
      [a.id, { kind: 'root' }],
      [b.id, undefined]
    ]
  )
})

const FOREIGN_AGENT = 'bot-group-member-foreign'
const FOREIGN_ROOM = 'foreign-room'

async function setupOwnerMove() {
  const { db, groups, call, send } = openRoom(':memory:')
  onTestFinished(() => db.close())
  groups.store.put(room)
  groups.store.put({
    ...room,
    id: FOREIGN_ROOM,
    members: [{ botId: 'foreign', sessionId: FOREIGN_AGENT }]
  })
  const causalRoot = await send('Original request')
  const target = await send('Display topic')
  const source = groups.store.append({
    groupId: ROOM,
    id: 'continuation',
    text: 'Follow-up to the original request',
    createdAt: 0,
    author: { kind: 'bot', id: 'scout', name: 'Scout' },
    turns: [],
    rootRequestId: causalRoot.id,
    rootSequence: causalRoot.sequence
  })
  const displayPlacement: BotGroupDisplayPlacement = { kind: 'attach', messageId: target.id }
  const params = { groupId: ROOM, messageId: source.id, displayPlacement }
  return { groups, call, causalRoot, target, source, displayPlacement, params }
}

it.each<{
  name: string
  options: RpcDispatchStreamingOptions
  agentSessionId?: string
  error: RegExp
}>([
  {
    name: 'local CLI agent from another room',
    options: { caller: LOCAL_CLI_RPC_CALLER },
    agentSessionId: FOREIGN_AGENT,
    error: /Only the room owner/
  },
  {
    name: 'local CLI agent in the same room',
    options: { caller: LOCAL_CLI_RPC_CALLER },
    agentSessionId: SCOUT,
    error: /Only the room owner/
  },
  {
    name: 'paired-device agent',
    options: { caller: { kind: 'paired-device', deviceId: 'phone', agent: true } },
    error: /Only the room owner/
  },
  {
    name: 'bot-share caller',
    options: {
      caller: { kind: 'paired-device', deviceId: 'teammate' },
      callerScope: { kind: 'bot-share', botId: 'scout', accountId: 'teammate', workspaceTier: true }
    },
    error: /not available to a shared agent's teammates/
  }
])(
  'refuses a $name and leaves the stored messages intact',
  async ({ options, agentSessionId, error }) => {
    const { groups, call, causalRoot, target, source, params } = await setupOwnerMove()
    expect(await call('reparent', params, options, agentSessionId)).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(error) }
    })
    expect(groups.store.roomMessages(ROOM, undefined)).toEqual([causalRoot, target, source])
  }
)

it.each<{ name: string; options: RpcDispatchStreamingOptions }>([
  { name: 'desktop owner', options: { caller: DESKTOP_RPC_CALLER } },
  {
    name: 'human on a paired device',
    options: {
      caller: { kind: 'paired-device', deviceId: 'phone' },
      callerScope: { kind: 'mobile' }
    }
  }
])('persists only the display placement for the $name', async ({ options }) => {
  const { groups, call, causalRoot, target, source, displayPlacement, params } =
    await setupOwnerMove()
  expect(await call('reparent', params, options)).toMatchObject({
    ok: true,
    result: { ok: true }
  })
  expect(groups.store.roomMessages(ROOM, undefined)).toEqual([
    causalRoot,
    target,
    { ...source, displayPlacement }
  ])
})

it('moves an existing child to the retried mail turn and accepts a still-open reply composer', async () => {
  const { groups, db, send, read, call, delivered } = await setup()
  const request = await send('@Scout Check the release')
  const [{ operationId: requestOperationId }] = request.turns
  await delivered(requestOperationId)
  const run = db.createRun({
    objective: 'Check the release',
    coordinatorHandle: 'fixture',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const worker = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskSpec: 'Check',
    taskRunId: run.id,
    startOptions: {}
  }).dispatch.id
  await groups.recordWorker(Promise.resolve(requestOperationId), worker)
  const from = `dispatch:${worker}`
  const mailbox = `orca_session_id:${SCOUT}`
  const receipt = db.insertMessage({
    runId: run.id,
    from,
    to: mailbox,
    type: 'worker_done',
    subject: 'Check completed'
  })
  const reserve = (operationId: string) =>
    groups.reserveMailTurn({
      sessionId: SCOUT,
      dispatchId: null,
      operationId,
      expectedRuntimeFence: 1,
      stillOwed: () => true,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [],
        from: {
          kind: 'agent',
          senders: [],
          orchestration: {
            message: 'mail-notice',
            mailbox,
            dispatchId: null,
            messages: [{ messageId: receipt.id, runId: run.id, from }]
          }
        }
      }
    })
  const original = hostTestOperationId()
  const replacement = hostTestOperationId()
  reserve(original)
  const parent = groups.store.operationMessage(original)!
  const placement = { kind: 'attach', messageId: parent.id, operationId: original }
  const child = await send('A reply to the mail turn', { displayPlacement: placement })

  reserve(replacement)
  groups.assertQueuedMessageAllowed(SCOUT, replacement)
  expect(() => groups.assertQueuedMessageAllowed(SCOUT, original)).toThrow()
  const page = await read()
  const updatedPlacement = { ...placement, operationId: replacement }
  expect(page.messages.find((message) => message.id === child.id)).toEqual({
    ...child,
    displayPlacement: updatedPlacement
  })
  expect(buildBotGroupThreadForest(page.messages)[0]).toMatchObject({
    id: request.id,
    children: expect.arrayContaining([
      expect.objectContaining({
        id: parent.id,
        children: [
          expect.objectContaining({
            id: `turn:${replacement}`,
            children: [expect.objectContaining({ id: child.id })]
          })
        ]
      })
    ])
  })
  expect(await send(child.text, { messageId: child.id, displayPlacement: placement })).toEqual({
    ...child,
    displayPlacement: updatedPlacement
  })
  const late = await send('Another reply from the open composer', { displayPlacement: placement })
  expect(late.displayPlacement).toEqual(updatedPlacement)
  expect(
    await call('send', {
      groupId: ROOM,
      revision: room.revision,
      messageId: randomUUID(),
      text: 'Invalid turn',
      displayPlacement: { ...placement, operationId: 'unknown-attempt' }
    })
  ).toMatchObject({ ok: false })
})

it('refreshes a moved older loaded message along with the latest page without changing the room revision', async () => {
  const { current, source, read, move } = await loadPlacementPages(80)
  const placement = { kind: 'attach' as const, messageId: 'post-2' }
  await move('post-80', placement)
  const updatedGroup = (await read()).group
  const withUpdatedGroup = reduceBotGroupTranscript(current, { kind: 'group', group: updatedGroup })
  const recent = await readBotGroupTranscript(read, withUpdatedGroup)
  const refreshed = reduceBotGroupTranscript(withUpdatedGroup, { kind: 'recent', page: recent })
  expect(recent.group.revision).toBe(room.revision)
  expect(refreshed?.messages).toHaveLength(80)
  expect(refreshed?.messages.find(({ id }) => id === source.id)).toEqual({
    ...source,
    displayPlacement: placement
  })
  expect(refreshed?.messages.at(-1)?.displayPlacement).toEqual(placement)
  expect(refreshed?.hasEarlier).toBe(false)
})

async function loadPlacementPages(count = 120) {
  const fixture = openRoom(':memory:')
  const { db, groups, read, move } = fixture
  onTestFinished(() => db.close())
  groups.store.put(room)
  for (let sequence = 1; sequence <= count; sequence++) {
    groups.store.append({
      id: `post-${sequence}`,
      groupId: ROOM,
      author: { kind: 'owner' },
      text: 'Release discussion',
      createdAt: sequence,
      turns: []
    })
  }
  const latest = await readBotGroupTranscript(read, null)
  const earlier = await readBotGroupTranscript(read, null, latest.messages[0].sequence)
  const current = reduceBotGroupTranscript(latest, { kind: 'earlier', page: earlier })
  expect(current?.messages).toHaveLength(80)
  const [source, target] = earlier.messages
  await move(source.id, { kind: 'attach', messageId: target.id })
  return { ...fixture, current, source }
}

it.each([
  {
    change: 'a second placement change',
    update: ({ move }: ReturnType<typeof openRoom>) =>
      move('post-43', { kind: 'attach', messageId: 'post-44' }),
    expectedRoom: { placementRevision: 2, name: 'Release', revision: 1 },
    secondPlacement: { kind: 'attach', messageId: 'post-44' }
  },
  {
    change: 'a room configuration change',
    update: ({ groups }: ReturnType<typeof openRoom>) =>
      groups.store.put({ ...groups.store.get(ROOM), name: 'Updated room', revision: 2 }),
    expectedRoom: { placementRevision: 1, name: 'Updated room', revision: 2 },
    secondPlacement: undefined
  }
])(
  'keeps both loaded pages when $change interrupts a placement refresh',
  async ({ update, expectedRoom, secondPlacement }) => {
    const fixture = await loadPlacementPages()
    const { current, read } = fixture
    let changed = false
    const page = await readBotGroupTranscript(async (query) => {
      if (query.beforeSequence !== undefined && !changed) {
        changed = true
        await update(fixture)
      }
      return read(query)
    }, current)
    const refreshed = reduceBotGroupTranscript(current, { kind: 'recent', page })
    expect(refreshed?.messages).toHaveLength(80)
    expect(refreshed).toMatchObject({ group: expectedRoom, hasEarlier: true })
    expect(refreshed?.messages[0]).toMatchObject({
      id: 'post-41',
      displayPlacement: { kind: 'attach', messageId: 'post-42' }
    })
    expect(refreshed?.messages.find(({ id }) => id === 'post-43')?.displayPlacement).toEqual(
      secondPlacement
    )
  }
)

it('keeps the loaded pages and their placement version until a quiet refresh can reconcile them', async () => {
  const { current, move, read } = await loadPlacementPages()
  const destinations = ['post-44', 'post-45', 'post-46', 'post-47', 'post-48', 'post-49']
  const page = await readBotGroupTranscript(async (query) => {
    if (query.beforeSequence !== undefined) {
      const messageId = destinations.shift()
      if (messageId) {
        await move('post-43', { kind: 'attach', messageId })
      }
    }
    return read(query)
  }, current)
  const deferred = reduceBotGroupTranscript(current, { kind: 'recent', page })
  expect(deferred?.messages).toHaveLength(80)
  expect(deferred?.group.placementRevision).toBe(current?.group.placementRevision)
  expect(deferred?.hasEarlier).toBe(true)

  const quiet = await readBotGroupTranscript(read, deferred)
  const refreshed = reduceBotGroupTranscript(deferred, { kind: 'recent', page: quiet })
  expect(refreshed?.messages).toHaveLength(80)
  expect(refreshed?.hasEarlier).toBe(true)
  expect(refreshed?.group.placementRevision).toBe((await read()).group.placementRevision)
  expect(refreshed?.messages[0]).toMatchObject({
    id: 'post-41',
    displayPlacement: { kind: 'attach', messageId: 'post-42' }
  })
})

it('resets to the latest page when room members change during a placement refresh', async () => {
  const { current, groups, read } = await loadPlacementPages()
  const members = room.members.slice(0, 1)
  const page = await readBotGroupTranscript(async (query) => {
    if (query.beforeSequence !== undefined) {
      groups.store.put({ ...groups.store.get(ROOM), members, revision: 2 })
    }
    return read(query)
  }, current)
  const refreshed = reduceBotGroupTranscript(current, { kind: 'recent', page })
  expect(refreshed?.messages).toHaveLength(40)
  expect(refreshed?.messages[0]?.id).toBe('post-81')
  expect(refreshed).toMatchObject({
    group: { members, revision: 2, placementRevision: 1 },
    hasEarlier: true
  })
})
