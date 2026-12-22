import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  HOST_TEST_NOW
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { assertBotGroupQueuedMessageAllowed, runtimeBotGroups } from './bot-group-runtime'
import { deliverTurn } from './bot-group-delivery'
import { busy, room, setup } from './bot-group-recovery.test-fixture'
import { queuedMessageReturnedNotice } from '../../shared/agent-session/view/structured-agent-session-queued-cards'

const holder: { host?: StructuredAgentSessionHost } = vi.hoisted(() => ({}))
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => holder.host!
}))

const GROUP = 'room-1'
const ROOM_MESSAGE = 'room-msg-2'
let rig: QueuedMessageTestRig | undefined
let cleanupDatabase: (() => void) | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
  cleanupDatabase?.()
  cleanupDatabase = undefined
})

it('a Stop returns the queued card of a stopped turn and shows its room turn as not started', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-stop-return-'))
  const db = new OrchestrationDb(join(dir, 'o.db'))
  cleanupDatabase = () => {
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
  const bot = {
    id: 'bot-0',
    name: 'Scout',
    avatar: null,
    agent: 'claude',
    hostId: 'local',
    paused: false,
    folderWorkspaceId: 'f1'
  }
  const runtime = {
    getOrchestrationDb: () => db,
    bots: { assertEnabled() {}, enabled: () => true, list: () => [bot] },
    notifyBotGroupsChanged() {},
    ensureStructuredAgentSessionHost: async () => {},
    updateFolderWorkspace: async () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the group paths here only read these runtime ports.
  const orca = runtime as unknown as OrcaRuntimeService
  const groups = runtimeBotGroups(orca)
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      assertQueuedMessageAllowed: (sessionId, messageId) =>
        assertBotGroupQueuedMessageAllowed(orca, sessionId, messageId)
    }
  })
  holder.host = rig.host
  const group: BotGroup = {
    id: GROUP,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/w',
    folderWorkspaceId: 'f1',
    createdAt: 0,
    members: [{ botId: 'bot-0', sessionId: HOST_TEST_SESSION }],
    replyMode: { kind: 'all' }
  }
  groups.store.put(group)

  await rig.workingSend()
  const queued = await rig.send('Behind the running turn', 'queue-if-active').result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('expected the send to queue')
  }
  const operationId = queued.value.queued.messageId
  const roomMessage: BotGroupMessage = {
    id: ROOM_MESSAGE,
    groupId: GROUP,
    sequence: 1,
    author: { kind: 'owner' },
    text: 'Behind the running turn',
    createdAt: 1,
    turns: [
      {
        operationId,
        botId: 'bot-0',
        botName: 'Scout',
        avatar: null,
        agent: 'claude',
        sessionId: HOST_TEST_SESSION
      }
    ]
  }
  groups.store.append(roomMessage, new Map())

  await groups.stop(GROUP, 'bot-0')

  const card = await rig.journal().queuedMessages.get(operationId)
  expect(card).toMatchObject({ state: 'returned', holdReason: null })
  expect(
    queuedMessageReturnedNotice(
      {
        returnedReason: card!.returnedReason,
        returnedRejection: card!.returnedRejection ?? undefined
      },
      'Scout',
      []
    )
  ).toBe('withdrawn')
  expect(groups.store.message(ROOM_MESSAGE)!.turns[0]).toMatchObject({
    operationId,
    error: 'This group request or member is no longer active.'
  })

  const later = await groups.send(
    {
      groupId: GROUP,
      messageId: mintAgentSessionOperationId(9),
      text: 'After the stop',
      revision: groups.store.room(GROUP, undefined).revision
    },
    {}
  )
  const laterOperation = later.turns[0]!.operationId
  await eventually(() =>
    expect(rig!.dispatch.mock.calls.some(([call]) => call.clientMessageId === laterOperation)).toBe(
      true
    )
  )
  expect(groups.store.message(later.id)!.turns[0]!.error).toBeUndefined()
})

it('keeps a reserved operation through busy context, post-journal room and queued admission reads', async () => {
  const { db, groups, store, append } = setup()
  const group = room()
  const sessionId = group.members[0].sessionId
  const current = await createQueuedMessageTestRig({
    sessionId,
    agent: 'claude',
    restartable: true,
    hostDeps: {
      assertQueuedMessageAllowed: (session, id) =>
        assertBotGroupQueuedMessageAllowed(groups.runtime, session, id)
    }
  })
  rig = current
  holder.host = current.host
  const running = await current.workingSend()
  const operationId = mintAgentSessionOperationId(HOST_TEST_NOW)
  const post = append(group, operationId)
  vi.spyOn(db, 'getBotGroupPendingContext').mockImplementationOnce(busy)
  const readRoom = db.getBotGroup.bind(db)
  const get = vi
    .spyOn(db, 'getBotGroup')
    .mockImplementationOnce(readRoom)
    .mockImplementationOnce(busy)
  await deliverTurn(groups, post, post.turns[0])
  expect(store.pending()).toEqual([])
  expect(store.message(post.id)?.turns[0].error).toBeUndefined()
  expect(await current.journal().queuedMessages.get(operationId)).toMatchObject({
    state: 'waiting'
  })

  get.mockImplementationOnce(busy)
  await current.settleAccepted(running, 'running')
  await eventually(async () =>
    expect(await current.journal().queuedMessages.get(operationId)).toMatchObject({
      state: 'dispatched'
    })
  )
  expect(store.message(post.id)?.turns[0].error).toBeUndefined()
})
