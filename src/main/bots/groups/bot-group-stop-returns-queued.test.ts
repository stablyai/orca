import { afterEach, expect, it, vi } from 'vitest'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { assertBotGroupQueuedMessageAllowed } from './bot-group-runtime'
import { deliverTurn } from '../bot-group-delivery'
import { busy, room, setup } from './bot-group-recovery.test-fixture'

const holder: { host?: StructuredAgentSessionHost } = vi.hoisted(() => ({}))
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => holder.host!
}))
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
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
  vi.spyOn(db.botGroups.messages, 'getBotGroupPendingContext').mockImplementationOnce(busy)
  const readRoom = db.botGroups.records.getBotGroup.bind(db.botGroups.records)
  const get = vi
    .spyOn(db.botGroups.records, 'getBotGroup')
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
