// A run may fold only when its host is certain it ended well and no person wrote in its chat.
import { expect, it } from 'vitest'
import type { AgentSessionLastTurn } from '../../shared/agent-session/lifecycle/records/agent-session-last-turn'
import type { BotChatTreeChat } from '../../shared/bots/bot-chat-tree'
import { messageFixture } from '../native-chat/agent-session-journal/writing/journal-sql-message.test-fixture'
import { JOURNAL_ASYNC_QUESTION_INDEXES } from '../native-chat/agent-session-journal/database/journal-async-question-index'
import { readJournalSqlRunOnlyChats } from '../native-chat/agent-session-journal/chat-reads/journal-sql-run-only-chats'
import { withFoldableRuns } from './bot-chat-foldable-runs'

const chat = (extra: Partial<BotChatTreeChat> = {}): BotChatTreeChat => ({
  chatId: 'c1',
  title: 'Check open reviews run 1',
  origin: 'automation',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0,
  ...extra
})

type Case = {
  chat?: Partial<BotChatTreeChat>
  turn?: AgentSessionLastTurn
  status?: string
  cleared?: boolean
  onlyRun?: string
  unreadable?: boolean
}

async function foldsAs(input: Case): Promise<string | undefined> {
  const run = {
    id: 'r1',
    automationId: 'hourly',
    chatSessionId: 'c1',
    status: input.status ?? 'completed'
  }
  const record = {
    lastTurn: 'turn' in input ? input.turn : { state: 'settled', outcome: 'success', at: 1 },
    ...(input.cleared ? { conversationCommand: {} } : {})
  }
  const [marked] = await withFoldableRuns(
    [chat(input.chat)],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only these run fields.
    { runs: [run] as never },
    { rootOf: (id) => id },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only these record fields.
    { getRecord: () => record as never },
    async () => {
      if (input.unreadable) {
        throw new Error('closed')
      }
      return new Map([['c1', input.onlyRun ?? 'r1']])
    }
  )
  return marked?.foldableRunOf
}

it('marks only a run that is certain to have ended well', async () => {
  expect(await foldsAs({})).toBe('hourly')
  const unsure: Case[] = [
    { turn: undefined },
    { turn: { state: 'open', at: 1 } },
    { turn: { state: 'settled', at: 1 } },
    ...(['failure', 'cancellation', 'superseded', 'interruption', 'unconfirmed'] as const).map(
      (outcome): Case => ({ turn: { state: 'settled', outcome, at: 1 } })
    ),
    // Cancelled or undelivered, though its agent then finished well.
    { status: 'dispatch_failed' },
    { status: 'dispatched' },
    { cleared: true },
    { onlyRun: 'another-run' },
    { unreadable: true },
    { chat: { live: 'replying' } },
    { chat: { live: 'needs-you' } },
    { chat: { runningTotal: 1 } },
    { chat: { origin: 'slack' } },
    { chat: { chatId: 'c2' } }
  ]
  for (const input of unsure) {
    expect(await foldsAs(input), JSON.stringify(input)).toBeUndefined()
  }
})

it('reads who wrote in a chat from its messages: any person counts, another agent does not', () => {
  const { db, seedSend } = messageFixture()
  const run = (runId: string) => ({ origin: 'automation-run', automationRun: { runId } })
  const bodies: Record<string, object[]> = {
    alone: [run('r1')],
    'worker-reported': [run('r1'), { from: { kind: 'agent', senders: [] } }],
    'person-wrote': [run('r1'), {}],
    'teammate-wrote': [run('r1'), { typedBy: { kind: 'person' } }],
    'chat-app-wrote': [run('r1'), { origin: 'connector' }],
    'two-runs': [run('r1'), run('r2')],
    'agent-only': [{ from: { kind: 'agent', senders: [] } }],
    empty: [],
    // The fixture's own send, from a person, is in this one.
    chat: [run('r1')]
  }
  seedSend()
  const insert = db.prepare(`INSERT INTO journal_queue_cards
    (session_id,epoch,message_id,revision,state,position,payload_json) VALUES(?,'epoch',?,0,'dispatched',?,?)`)
  for (const [sessionId, sent] of Object.entries(bodies)) {
    sent.forEach((body, index) =>
      insert.run(sessionId, `m${index}`, index, JSON.stringify({ body }))
    )
  }
  expect(readJournalSqlRunOnlyChats(db, Object.keys(bodies))).toEqual([
    ['alone', 'r1'],
    ['worker-reported', 'r1']
  ])
})

it('never folds a run that asked something, whose question outlives a restart', () => {
  const { db, seedItem } = messageFixture()
  db.exec(JOURNAL_ASYNC_QUESTION_INDEXES)
  db.prepare(`INSERT INTO journal_queue_cards
    (session_id,epoch,message_id,revision,state,position,payload_json)
    VALUES('chat','epoch','m',0,'dispatched',0,?)`).run(
    JSON.stringify({ body: { automationRun: { runId: 'r1' } } })
  )
  expect(readJournalSqlRunOnlyChats(db, ['chat'])).toEqual([['chat', 'r1']])
  const input = { questions: [{ id: 'q', header: 'Deploy', question: 'Deploy now?' }] }
  seedItem({
    itemId: 'codex:ask-1',
    revision: 0,
    sequence: 8,
    observedAt: 80,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'tool-call', name: 'request_user_input_async', input }]
    }
  })
  expect(readJournalSqlRunOnlyChats(db, ['chat'])).toEqual([])
})
