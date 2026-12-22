import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import { readBotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { room, setup } from './bot-group-recovery.test-fixture'
import { journalSubmission } from './bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({ journalReads: () => ({ operationWindow: journal }) })
}))

const SCOUT = 'bot-group-member-release'
const WRITER = 'bot-group-member-writer'
const NOW = 2_000_000_000_000

afterEach(() => {
  vi.useRealTimers()
})

function finishedTurn(operationId: string, completedAt: number, text: string) {
  const bodies: AgentJournalItemBody[] = [
    { kind: 'turn', turnId: operationId, state: 'completed', userItemId: 'prompt', completedAt },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Mail' }] },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  ]
  const items = bodies.map((body, index) => ({
    itemId: ['turn', 'prompt', 'reply'][index],
    revision: 1,
    sequence: index + 1,
    observedAt: completedAt,
    ...(index ? { turnScope: { kind: 'turn', turnItemId: 'turn' } } : {}),
    body
  }))
  const submission = journalSubmission({ clientMessageId: operationId, providerItemId: 'prompt' })
  return { snapshot: { items, submissions: [submission] } }
}

it.each([
  { place: 'the room', threadId: undefined, elsewhere: 'thread-notes' },
  { place: 'a thread', threadId: 'thread-notes', elsewhere: undefined }
])(
  "posts the reply to any mail from a member's own worker below newer posts in $place, its hand-off chain after it",
  async ({ threadId, elsewhere }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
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
    const { db, groups, store } = setup({ bots })
    const group = room()
    const members = [...group.members, { botId: 'writer', sessionId: WRITER }]
    const others = members.map((member) => ({ ...member, sessionId: `${member.sessionId}-other` }))
    store.put({
      ...group,
      members: threadId ? others : members,
      threads: [{ id: 'thread-notes', createdAt: 0, members: threadId ? members : others }]
    })
    const scout = { botId: 'scout', botName: 'Scout', avatar: null, agent: 'claude' } as const
    const ownerPost = {
      groupId: group.id,
      threadId,
      author: { kind: 'owner' },
      createdAt: 1
    } as const
    store.append({
      ...ownerPost,
      id: 'post',
      text: 'Ship it',
      turns: [{ ...scout, sessionId: SCOUT, operationId: 'ask', reply: 'Started' }]
    })
    store.append({ ...ownerPost, id: 'later-post', text: 'And the notes', turns: [] })
    store.append({ ...ownerPost, threadId: elsewhere, id: 'elsewhere', text: 'Hi', turns: [] })
    const run = db.createRun({
      objective: 'Release',
      coordinatorHandle: 'term_c',
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: null
    })
    const worker = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 1,
      taskSpec: 'w',
      taskRunId: run.id,
      startOptions: {}
    }).dispatch
    store.bindWorker(worker.id, 'ask')
    const messages = (['status', 'escalation', 'worker_done'] as const).map((type) => ({
      messageId: db.insertMessage({
        runId: run.id,
        from: `dispatch:${worker.id}`,
        to: `orca_session_id:${SCOUT}`,
        subject: type,
        type
      }).id
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId: SCOUT,
      operationId: 'report',
      body: { from: { orchestration: { message: 'mail-notice', messages } } }
    } as never)

    const finish = async (sessionId: string, operationId: string, at: number, text: string) => {
      journal.mockResolvedValueOnce(finishedTurn(operationId, at, text))
      await noteBotGroupMemberReply(groups.runtime, sessionId, operationId)
    }
    await finish(SCOUT, 'report', NOW + 1_000, '@Writer finish')
    const handedOff = store.message('handoff:report:writer')!.turns[0]!.operationId
    await finish(WRITER, handedOff, NOW + 2_000, '@Scout check')

    const read = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.read')!
    const page = await readBotGroupTranscript(
      (query) =>
        read.handler(read.params.parse({ groupId: group.id, threadId, ...query }), {
          runtime: groups.runtime,
          caller: { kind: 'desktop' }
        }),
      null
    )
    expect(botGroupRoomTimeline(page.messages, page.replies).map((row) => row.id)).toEqual([
      'post',
      `mail:${SCOUT}:${messages.map(({ messageId }) => messageId).join(',')}`,
      'later-post',
      'reply:report',
      'handoff:report:writer',
      `handoff:${handedOff}:scout`
    ])
  }
)
