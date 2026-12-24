import { expect, it, onTestFinished, vi } from 'vitest'
import { botGroupPeerLine } from '../../shared/bots/bot-group-peer-line'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { structuredMailSource } from '../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import { botAnswerPayload } from '../runtime/rpc/methods/orchestration/messaging/bot-request-answer'
import { tellSender } from '../runtime/rpc/methods/orchestration/messaging/bot-request-sender-notice'
import { createOrchestrationRpcHarness } from '../runtime/rpc/methods/orchestration/rpc-test-harness'
import { makeTestBot } from './bot.test-fixture'
import { runtimeBotGroups } from './bot-group-runtime'

const session = (id: string) => `bot-group-member-${id}`

function room() {
  const harness = createOrchestrationRpcHarness()
  const { db, runtime, activeRunId } = harness.setup()
  onTestFinished(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })
  const bots = ['A', 'B', 'C'].map((id) => makeTestBot({ id, name: id }))
  vi.spyOn(runtime.bots, 'list').mockReturnValue(bots)
  vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
  const groups = runtimeBotGroups(runtime)
  groups.store.put({
    id: 'room',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: bots.map(({ id }) => ({ botId: id, sessionId: session(id) })),
    replyMode: { kind: 'all' }
  })
  const post = groups.store.append({
    id: 'post',
    groupId: 'room',
    author: { kind: 'owner' },
    text: 'Ship it',
    createdAt: 0,
    turns: []
  })
  const mailbox = `run:${activeRunId}`
  const ask = (toBotId: string, subject: string, threadId?: string) => {
    const question = { fromBotId: 'A', toBotId, purpose: 'question', depth: 1 } as const
    const to = `orca_session_id:${session(toBotId)}`
    const admitted = db.admitBotRequest({
      ...question,
      rootKey: post.id,
      record: JSON.stringify({
        ...question,
        fromBotName: 'A',
        toBotName: toBotId,
        askers: [{ kind: 'owner' }],
        request: post.text,
        conversation: null,
        group: {
          id: post.groupId,
          rootRequestId: post.id,
          rootSequence: post.sequence,
          sourceSessionId: session('A'),
          targetSessionId: session(toBotId)
        }
      }),
      message: { from: mailbox, to, subject, type: 'question', threadId }
    })
    if (admitted.kind !== 'sent') {
      throw new Error('Question not admitted')
    }
    return admitted.message
  }
  const reply = (original: MessageRow) =>
    db.insertMessage({
      from: original.to_handle,
      to: original.from_handle,
      subject: original.subject,
      body: 'Yes',
      threadId: original.thread_id ?? original.id,
      replyTo: original.id,
      payload: botAnswerPayload(db, original)
    })
  const deliver = (to: string, ...batch: MessageRow[]) => {
    const from = structuredMailSource({
      db,
      mailboxHandle: batch[0]!.to_handle,
      dispatchId: null,
      batch,
      senderSnapshot: () => ({ name: null, agent: null })
    })
    groups.reserveMailTurn({
      sessionId: session(to),
      operationId: `wake-${batch[0]!.id}`,
      dispatchId: null,
      expectedRuntimeFence: 1,
      stillOwed: () => true,
      body: { kind: 'message', role: 'user', blocks: [], from }
    })
  }
  const wake = (...batch: MessageRow[]) => deliver('A', ...batch)
  const lines = () => groups.store.messages('room').slice(1)
  const draft = ask('B', 'Draft ready?')
  const review = ask('C', 'Review done?')
  tellSender(runtime, db, draft, 'unanswered', 'ended')
  const notice = db.getThreadMessagesFor(draft.id, mailbox)[0]!
  return { deliver, wake, notice, draft, review, reply, ask, lines }
}

it('keeps the notice neutral and credits late and repeated answers on distinct requests', () => {
  const { wake, notice, draft, review, reply, ask, lines } = room()
  wake(notice)
  expect(botGroupPeerLine(lines()[0]!)).toEqual({ kind: 'followed', bot: 'A' })
  wake(reply(review))
  wake(reply(draft))
  wake(reply(ask('B', 'Notes ready?')))
  expect(lines().map((line) => line.answeredBy?.name)).toEqual([undefined, 'C', 'B', 'B'])
})

it('credits the answering peer when an unanswered notice leads the same wake', () => {
  const { wake, notice, review, reply, lines } = room()
  wake(notice, reply(review))
  expect(lines().map((line) => line.answeredBy)).toEqual([{ id: 'C', name: 'C' }])
})

it('credits the answer to a question sent inside an older thread', () => {
  const { wake, draft, reply, ask, lines } = room()
  wake(reply(ask('C', 'Follow-up?', draft.id)))
  expect(lines().map((line) => line.answeredBy?.name)).toEqual(['C'])
})

it('credits a second reply in the same exchange', () => {
  const { wake, review, reply, lines } = room()
  const first = reply(review)
  wake(first)
  wake(reply(reply(first)))
  expect(lines().map((line) => line.answeredBy?.name)).toEqual(['C', 'C'])
})

it('links a read to the requests it has answers to, not to one that only sent a notice', () => {
  const { deliver, wake, notice, draft, review, reply, ask, lines } = room()
  const threaded = ask('C', 'Follow-up?', draft.id)
  deliver('B', draft)
  deliver('C', review)
  deliver('C', threaded)
  const [, reviewed, followedUp] = lines()
  wake(notice)
  wake(reply(review), notice, reply(threaded))
  expect(lines().map((line) => line.answeredLines)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    [reviewed!.id, followedUp!.id]
  ])
})
