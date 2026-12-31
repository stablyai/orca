import { expect, it, onTestFinished, vi } from 'vitest'
import type { BotGroupTurn } from '#shared/bots/groups/bot-group'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import { readBotGroupTranscript } from '#shared/bots/groups/bot-group-transcript'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import { BOT_GROUP_METHODS } from '../../runtime/rpc/methods/bots/groups/bot-groups'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { sendingGroupOperation } from './bot-group-turn-operation'
import { room, setup } from './bot-group-recovery.test-fixture'
import { groupTurnSnapshot, journalSubmission } from '../chats/bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({ journalReads: () => ({ operationWindow: journal }) })
}))

const SCOUT = 'bot-group-member-release'
const WRITER = 'bot-group-member-writer'

function releaseRoom({ threadId, elsewhere }: { threadId?: string; elsewhere?: string }) {
  vi.useFakeTimers({ toFake: ['Date'], now: 21 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const bots = {
    enabled: () => true,
    assertEnabled: () => {},
    list: () =>
      ['Scout', 'Writer'].map((name) => ({
        id: name.toLowerCase(),
        name,
        avatar: null,
        agent: 'claude'
      }))
  }
  const { db, groups, store } = setup({ bots: { records: bots } })
  const group = room()
  const members = [...group.members, { botId: 'writer', sessionId: WRITER }]
  const others = members.map((member) => ({ ...member, sessionId: `${member.sessionId}-other` }))
  store.put({
    ...group,
    members: threadId ? others : members,
    threads: [{ id: 'thread-notes', createdAt: 0, members: threadId ? members : others }]
  })
  const post = (place: string | undefined, id: string, turns: BotGroupTurn[] = []) =>
    store.append({
      id,
      groupId: group.id,
      threadId: place,
      author: { kind: 'owner' },
      text: id,
      createdAt: 1,
      turns
    })
  const root = post(threadId, 'post', [
    {
      botId: 'scout',
      botName: 'Scout',
      avatar: null,
      agent: 'claude',
      sessionId: SCOUT,
      operationId: 'ask',
      reply: 'Started'
    }
  ])
  post(threadId, 'later-post')
  post(elsewhere, 'elsewhere')
  const run = db.runs.createRun({
    objective: 'Release',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const worker = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 1,
    taskSpec: 'w',
    taskRunId: run.id,
    startOptions: {}
  }).dispatch
  store.bindWorker(worker.id, 'ask')
  const workerMail = (type: 'status' | 'escalation' | 'question' | 'worker_done') =>
    db.messages.insertMessage({
      runId: run.id,
      from: `dispatch:${worker.id}`,
      to: `orca_session_id:${SCOUT}`,
      subject: type,
      type
    })
  /** Scout's running turn asks Writer, as `orca orchestration send --to bot:Writer` does. */
  const askWriter = (operationId: string, mail: { subject?: string; body?: string } = {}) => {
    const request = {
      fromBotId: 'scout',
      toBotId: 'writer',
      purpose: 'question',
      depth: 1
    } as const
    const group = {
      id: root.groupId,
      rootRequestId: root.id,
      rootSequence: root.sequence,
      sourceSessionId: SCOUT,
      targetSessionId: WRITER
    }
    const admitted = db.botRequests.admitBotRequest({
      ...request,
      rootKey: root.id,
      record: JSON.stringify({ ...request, group }),
      message: {
        runId: run.id,
        from: `orca_session_id:${SCOUT}`,
        to: `orca_session_id:${WRITER}`,
        subject: mail.subject ?? 'Notes ready?',
        ...(mail.body === undefined ? {} : { body: mail.body }),
        type: 'question'
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error('Question not admitted')
    }
    groups.noteMailed({ operationId }, 'writer', admitted.message.id)
    return admitted.message
  }
  /** Another member's mail in the same request root, addressed to Writer. */
  const otherMemberMail = (subject: string, body: string) => {
    const request = {
      fromBotId: 'other',
      toBotId: 'writer',
      purpose: 'question',
      depth: 1
    } as const
    const group = {
      id: root.groupId,
      rootRequestId: root.id,
      rootSequence: root.sequence,
      sourceSessionId: SCOUT,
      targetSessionId: WRITER
    }
    const admitted = db.botRequests.admitBotRequest({
      ...request,
      rootKey: root.id,
      record: JSON.stringify({ ...request, group }),
      message: {
        runId: run.id,
        from: `orca_session_id:${SCOUT}-other`,
        to: `orca_session_id:${WRITER}`,
        subject,
        body,
        type: 'question'
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error('Other member mail not admitted')
    }
    return admitted.message
  }
  const answer = (question: MessageRow) =>
    db.messages.insertMessage({
      runId: run.id,
      from: question.to_handle,
      to: question.from_handle,
      subject: 'Re: Notes ready?',
      threadId: question.id,
      replyTo: question.id
    })
  const wake = (sessionId: string, operationId: string, ...mails: MessageRow[]) => {
    const messages = mails.map(({ id }) => ({ messageId: id }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId,
      operationId,
      body: { from: { orchestration: { message: 'mail-notice', messages } } }
    } as never)
    return store.operationMessage(operationId)!.id
  }
  const withdraw = (operationId: string) => groups.settleWithdrawnTurns(SCOUT, [operationId])
  /** Ends a member's turn, a tick after the one before it, with the operations that joined it. */
  const finish = async (
    sessionId: string,
    operationId: string,
    text: string,
    ...joined: string[]
  ) => {
    const { items, submissions } = groupTurnSnapshot(operationId, 'success', {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text }]
    })
    const completedAt = Date.now()
    vi.setSystemTime(completedAt + 1)
    journal.mockResolvedValueOnce({
      snapshot: {
        items: items.map((item) =>
          item.body.kind === 'turn' ? { ...item, body: { ...item.body, completedAt } } : item
        ),
        submissions: [
          ...submissions,
          ...joined.map((clientMessageId) =>
            journalSubmission({
              clientMessageId,
              answeredInTurn: { via: 'steer', turnItemId: operationId }
            })
          )
        ]
      }
    })
    await noteBotGroupMemberReply(groups.runtime, sessionId, operationId)
  }
  const shown = async () => {
    const read = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.read')!
    const page = await readBotGroupTranscript(
      (query) =>
        read.handler(read.params.parse({ groupId: group.id, threadId, ...query }), {
          runtime: groups.runtime,
          caller: { kind: 'desktop' }
        }),
      null
    )
    return botGroupRoomTimeline(page.messages, page.replies).map((row) => row.id)
  }
  return {
    groups,
    store,
    post,
    workerMail,
    askWriter,
    otherMemberMail,
    answer,
    wake,
    withdraw,
    finish,
    shown
  }
}

it.each([
  { place: 'the room', threadId: undefined, elsewhere: 'thread-notes' },
  { place: 'a thread', threadId: 'thread-notes', elsewhere: undefined }
])(
  "posts the reply to any mail from a member's own worker below newer posts in $place, its hand-off chain after it",
  async ({ threadId, elsewhere }) => {
    const { store, workerMail, wake, finish, shown } = releaseRoom({ threadId, elsewhere })
    const types = ['status', 'escalation', 'question', 'worker_done'] as const
    const report = wake(SCOUT, 'report', ...types.map(workerMail))
    await finish(SCOUT, 'report', '@Writer finish')
    const handedOff = store.message('handoff:report:writer')!.turns[0]!.operationId
    await finish(WRITER, handedOff, '@Scout check')

    expect(await shown()).toEqual([
      'post',
      'later-post',
      report,
      'handoff:report:writer',
      `handoff:${handedOff}:scout`
    ])
  }
)

it("posts the reply to another member's answer where it ends, below the reply that asked", async () => {
  const { store, post, workerMail, askWriter, answer, wake, finish, shown } = releaseRoom({
    elsewhere: 'thread-notes'
  })
  const report = wake(SCOUT, 'report', workerMail('question'))
  const question = askWriter('report')
  const asked = wake(WRITER, 'writer-turn', question)
  expect(store.message(asked)?.requester).toEqual({
    id: 'scout',
    name: 'Scout',
    question: 'Notes ready?'
  })
  await finish(SCOUT, 'report', 'Asking Writer for the notes')
  await finish(WRITER, 'writer-turn', 'Ready')
  const read = wake(SCOUT, 'read', answer(question), workerMail('status'))
  post(undefined, 'newest-post')
  await finish(SCOUT, 'read', 'The notes are ready')

  expect(await shown()).toEqual(['post', 'later-post', report, asked, 'newest-post', read])
})

it('quotes the ask once when the mail body starts with its subject', async () => {
  const { store, workerMail, askWriter, wake } = releaseRoom({})
  wake(SCOUT, 'report', workerMail('question'))
  const question = askWriter('report', {
    subject: 'Notes ready?',
    body: 'Notes ready?\nWhich notes are done?'
  })
  const asked = wake(WRITER, 'writer-turn', question)
  expect(store.message(asked)?.requester).toEqual({
    id: 'scout',
    name: 'Scout',
    question: 'Notes ready? Which notes are done?'
  })
})

it("quotes only the requester's own mail when another member writes in the same request", async () => {
  const { store, workerMail, askWriter, otherMemberMail, wake } = releaseRoom({})
  wake(SCOUT, 'report', workerMail('question'))
  const question = askWriter('report', { subject: 'Notes ready?', body: 'Are the notes ready?' })
  const other = otherMemberMail('Unrelated update', 'I am still working')
  const asked = wake(WRITER, 'writer-turn', question, other)
  expect(store.message(asked)?.requester).toEqual({
    id: 'scout',
    name: 'Scout',
    question: 'Notes ready? Are the notes ready?'
  })
})

it.each([
  ['the question its job came from', 'ask', { id: 'post', text: 'post' }],
  ['none when nothing records that question', undefined, { id: 'post' }],
  ['none when the recorded turn is lost', 'gone', { id: 'post' }]
])('an answer to mail that work of its own sent quotes %s', async (_, originTurnItemId, serves) => {
  const { groups, store, post, askWriter, answer, wake, finish } = releaseRoom({})
  const { turns } = store.message('post')!
  post(undefined, 'seats', [{ ...turns[0]!, operationId: 'seats' }])
  const [photos, seats, own] = ['ask', 'seats', 'own'].map((id) => groupTurnSnapshot(id, 'success'))
  const { body } = own.items[0]!
  const woken = body.kind === 'turn' ? { ...body, userItemId: 'own', originTurnItemId } : body
  const snapshot = {
    items: [...photos.items, ...seats.items, { ...own.items[0]!, body: woken }],
    submissions: [...photos.submissions, ...seats.submissions]
  }
  journal.mockResolvedValue({ snapshot, complete: true })
  onTestFinished(() => void journal.mockReset())
  const sent = await sendingGroupOperation(groups, SCOUT, { operationWindow: journal }, 'own')
  const read = wake(SCOUT, 'read', answer(askWriter(sent!.operationId)))
  post(undefined, 'newest-post')
  await finish(SCOUT, 'read', 'All fine')
  expect(store.message(read)).toMatchObject({ turns: [{ reply: 'All fine' }] })
  expect(store.message(read)!.serves).toEqual(serves)
})

it('leaves the reply last when the answer it asked for came while that turn still ran', async () => {
  const { store, post, workerMail, askWriter, answer, wake, finish, shown } = releaseRoom({
    elsewhere: 'thread-notes'
  })
  const report = wake(SCOUT, 'report', workerMail('worker_done'))
  const question = askWriter('report')
  const asked = wake(WRITER, 'writer-turn', question)
  await finish(WRITER, 'writer-turn', 'Ready')
  const read = wake(SCOUT, 'read', answer(question))
  post(undefined, 'newest-post')
  await finish(SCOUT, 'report', 'Writer says ready. Released.', 'read')

  expect(store.message(read)!.turns).toMatchObject([
    { operationId: 'read', reply: null, openerKeepsTurn: true, endedAt: 22 }
  ])
  expect(await shown()).toEqual(['post', 'later-post', asked, read, 'newest-post', report])
})

it('leaves the reply last when the answer it asked for was withdrawn before its turn started', async () => {
  const { post, workerMail, askWriter, answer, wake, withdraw, finish, shown } = releaseRoom({
    elsewhere: 'thread-notes'
  })
  const report = wake(SCOUT, 'report', workerMail('worker_done'))
  const question = askWriter('report')
  const asked = wake(WRITER, 'writer-turn', question)
  await finish(WRITER, 'writer-turn', 'Ready')
  const read = wake(SCOUT, 'read', answer(question))
  await withdraw('read')
  post(undefined, 'newest-post')
  await finish(SCOUT, 'report', 'Released.')

  expect(await shown()).toEqual(['post', 'later-post', asked, read, 'newest-post', report])
})
