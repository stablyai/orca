import { afterEach, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { TopoRuntimeService } from '../runtime/topo-runtime'
import { runJournalTransaction } from '../native-chat/agent-session-journal/database/journal-database'
import { writeJournalDomainCurrentItem } from '../native-chat/agent-session-journal/journal-domain-current-item'
import {
  readJournalDomainOperationWindow,
  type JournalOperationWindowAnchors
} from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import { botChatReads } from './bot-chat-reads'
import { ownerChatLines } from './bot-memory-tidy-up'

const target = { sessionId: 'chat', epoch: 'epoch' }
const db = new Database(':memory:')
afterEach(() => db.close())

vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async (anchors: JournalOperationWindowAnchors) =>
        readJournalDomainOperationWindow(
          new JournalSqlScope(db, target.sessionId, target.epoch),
          anchors
        )
    })
  })
}))

const message = (role: 'user' | 'assistant' | 'reasoning', text: string): AgentJournalItemBody => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})

// #70980: one long chat's tool calls and reasoning passed the reply limit, and no chat was tidied.
it("reads Tidy-up's lines without tool calls or reasoning, but keeps a row of no known turn", async () => {
  const thread = { kind: 'thread' } as const
  const inTurn = (turnItemId: string) => ({ kind: 'turn', turnItemId }) as const
  const rows: [string, AgentJournalItemBody, AgentJournalRenderItem['turnScope']][] = [
    ['ask', message('user', 'Ship it today.'), thread],
    ['turn', { kind: 'turn', turnId: 't1', state: 'completed', userItemId: 'ask' }, thread],
    ['reasoning', message('reasoning', 'Which release?'), inTurn('turn')],
    [
      'tool',
      { kind: 'tool-call', name: 'shell', callId: 'c', input: {}, state: 'completed' },
      inTurn('turn')
    ],
    ['reply', message('assistant', 'On it.'), inTurn('turn')],
    ['ask-2', message('user', 'Thanks.'), thread],
    // It ends the reach of the ask above, so the next turn, which names no opener, isn't the owner's.
    ['reasoning-unplaced', message('reasoning', 'Whose turn?'), { kind: 'unknown' }],
    ['turn-2', { kind: 'turn', turnId: 't2', state: 'completed' }, thread],
    ['reply-2', message('assistant', 'Not for the owner.'), inTurn('turn-2')]
  ]
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`).run(rows.length)
  runJournalTransaction(db, () => {
    for (const [index, [itemId, body, turnScope]] of rows.entries()) {
      const item = { itemId, revision: 1, sequence: index + 1, observedAt: 10, body, turnScope }
      writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
    }
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the stubbed host lookup takes the runtime.
  const read = await botChatReads({} as TopoRuntimeService).messagesSince('chat', 5)

  expect(read.items.map((item) => item.itemId)).toEqual([
    'ask',
    'turn',
    'reply',
    'ask-2',
    'reasoning-unplaced',
    'turn-2',
    'reply-2'
  ])
  expect(ownerChatLines(read, 5)).toEqual([
    { by: 'owner', text: 'Ship it today.' },
    { by: 'bot', text: 'On it.' },
    { by: 'owner', text: 'Thanks.' }
  ])
})
