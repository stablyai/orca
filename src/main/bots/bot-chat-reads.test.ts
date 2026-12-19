import { tmpdir } from 'node:os'
import { afterAll, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runJournalTransaction } from '../native-chat/agent-session-journal/database/journal-database'
import { readJournalDomainBotMemorySources } from '../native-chat/agent-session-journal/journal-domain-bot-memory-sources'
import { writeJournalDomainCurrentItem } from '../native-chat/agent-session-journal/journal-domain-current-item'
import {
  readJournalDomainOperationWindow,
  type JournalOperationWindowAnchors
} from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { readJournalSqlDatabase } from '../native-chat/agent-session-journal/journal-sql-database-read'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import { botChatJournal, botChatReads } from './bot-chat-reads'
import { ownerChatLines } from './bot-memory-tidy-up'
import { NO_BOT_MEMORY_SOURCES } from './bot-turn-rows'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

const target = { sessionId: 'chat', epoch: 'epoch' }
const db = new Database(':memory:')
afterAll(() => db.close())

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

type ChatRow = [string, AgentJournalItemBody, AgentJournalRenderItem['turnScope'], number?]

function seedChat(database: Database, rows: ChatRow[]): void {
  migrateJournalDomainSchema(database)
  database
    .prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`)
    .run(rows.length)
  runJournalTransaction(database, () => {
    for (const [index, [itemId, body, turnScope, sequence = index + 1]] of rows.entries()) {
      const item = {
        itemId,
        revision: 1,
        sequence,
        sequenceIndex: index,
        observedAt: 10,
        body,
        turnScope
      }
      writeJournalDomainCurrentItem(database, target, { item, hidden: false, ownerFence: 1 })
    }
  })
}

// #70980: one long chat's tool calls and reasoning passed the reply limit, and no chat was tidied.
it("reads Tidy-up's lines without tool calls or reasoning, but keeps a row of no known turn", async () => {
  const thread = { kind: 'thread' } as const
  const inTurn = (turnItemId: string) => ({ kind: 'turn', turnItemId }) as const
  const rows: ChatRow[] = [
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
  seedChat(db, rows)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the stubbed host lookup takes the runtime.
  const read = await botChatReads({} as OrcaRuntimeService).messagesSince('chat', 5)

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

it('keeps a pending sender before a late result of the previous turn after a restart', async () => {
  const chat = new Database(':memory:')
  const thread = { kind: 'thread' } as const
  const prior = { kind: 'turn', turnItemId: 't1' } as const
  const ask = (memorySource: string): AgentJournalMessageItem => ({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Save this' }],
    memorySource
  })
  const turn = (turnId: string, userItemId: string): AgentJournalItemBody => ({
    kind: 'turn',
    turnId,
    userItemId,
    state: 'completed',
    outcome: 'success'
  })
  try {
    seedChat(chat, [
      ['earlier', ask('Robin'), thread, 2],
      ['first', ask('Bob'), thread],
      ['t1', turn('t1', 'first'), thread],
      ['steer', ask('Ally'), prior],
      ['pending', ask('Sam'), thread],
      ['late', message('assistant', 'Done'), prior],
      ['next', ask('Dana'), thread],
      ['t2', turn('t2', 'next'), thread]
    ])
    const scope = new JournalSqlScope(chat, target.sessionId, target.epoch)
    const journal = botChatJournal(async () => ({
      operationWindow: async (anchors) => readJournalDomainOperationWindow(scope, anchors),
      botMemorySources: async (after) => readJournalDomainBotMemorySources(scope, after),
      turnRanSince: async () => false
    }))
    const sources = await journal.sourcesAfter('chat', null, 't2')
    expect(sources.places.map(({ place }) => place)).toEqual(['Sam', 'Dana'])
  } finally {
    chat.close()
  }
})

it('reads a real SQLite peer latest turn without hitting submissions or returning prior turns', async () => {
  const peerDb = new Database(':memory:')
  try {
    migrateJournalDomainSchema(peerDb)
    ensureAgentSessionAttachmentClaimTables(peerDb)
    peerDb
      .prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',0,1)`)
      .run()
    const identity = {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'host',
      agent: 'codex' as const,
      providerHandle: codexProviderHandle('thread')
    }
    const turnScope = { kind: 'thread' as const }
    let seq = 1
    const writeItem = (itemId: string, body: AgentJournalItemBody) =>
      writeJournalDomainCurrentItem(peerDb, target, {
        item: { itemId, revision: 1, sequence: seq++, observedAt: 10, body, turnScope },
        hidden: false,
        ownerFence: 1
      })
    runJournalTransaction(peerDb, () => {
      for (const [i, state] of [
        [1, 'completed'],
        [2, 'running']
      ] as const) {
        const clientMessageId = `m${i}`
        const body: AgentJournalMessageItem = {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: `t${i}` }]
        }
        const input = {
          clientMessageId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat', body),
          fence: 1,
          origin: 'client' as const,
          source: { kind: 'user' as const },
          handoverRecorded: true as const
        }
        applyJournalDomainSubmission(
          peerDb,
          tmpdir(),
          target,
          { kind: 'submission', input },
          { identity },
          1_800_000_000_000 + seq++
        )
        writeItem(`turn-${i}`, {
          kind: 'turn',
          turnId: `t${i}`,
          state,
          userItemId: agentJournalSubmissionKey(clientMessageId)
        })
        writeItem(`edit-${i}`, {
          kind: 'tool-call',
          name: 'Edit',
          input: { file_path: 'MEMORY.md', new_string: `- f${i}` },
          state: 'completed'
        })
      }
      peerDb.prepare(`UPDATE journal_chat_state SET last_sequence=?`).run(seq)
    })

    let submissionQueries = 0
    const prepare = peerDb.prepare.bind(peerDb)
    peerDb.prepare = (sql: string) => {
      submissionQueries += Number(sql.includes('journal_submission_attempts'))
      return prepare(sql)
    }
    const journal = botChatJournal(async () => ({
      botMemorySources: async () => NO_BOT_MEMORY_SOURCES,
      turnRanSince: async () => true,
      operationWindow: async (anchors) =>
        readJournalDomainOperationWindow(
          new JournalSqlScope(peerDb, target.sessionId, target.epoch),
          anchors
        )
    }))
    const items = await journal.latestTurn('chat')
    expect(submissionQueries).toBe(0)
    expect(items?.map((item) => item.body.kind)).toEqual(['turn', 'tool-call'])
    expect(items?.[0]?.body.kind === 'turn' && items[0].body.turnId).toBe('t2')
  } finally {
    peerDb.close()
  }
})

it('batches multi-session turnsRanSince and sourcesAfterMany in one SQLite read with unconverted fallback', async () => {
  const batchDb = new Database(':memory:')
  try {
    migrateJournalDomainSchema(batchDb)
    batchDb
      .prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
        VALUES('idle','workspace','e1',2,1),('active','workspace','e2',2,1),('pending','workspace',NULL,0,0)`)
      .run()
    const writeRow = (
      sessionId: string,
      epoch: string,
      sequence: number,
      body: AgentJournalItemBody
    ) =>
      writeJournalDomainCurrentItem(
        batchDb,
        { sessionId, epoch },
        {
          item: {
            itemId: `${sessionId}-${sequence}`,
            revision: 1,
            sequence,
            observedAt: 10,
            body,
            turnScope: { kind: 'thread' }
          },
          hidden: false,
          ownerFence: 1
        }
      )
    runJournalTransaction(batchDb, () => {
      writeRow('idle', 'e1', 1, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'old' }],
        memorySource: 'Old Source'
      })
      writeRow('idle', 'e1', 2, {
        kind: 'turn',
        turnId: 't-idle',
        state: 'completed',
        completedAt: 50
      })
      writeRow('active', 'e2', 1, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'new' }],
        memorySource: 'Active Source'
      })
      writeRow('active', 'e2', 2, {
        kind: 'turn',
        turnId: 't-active',
        state: 'running'
      })
    })
    const journal = botChatJournal(
      async () => ({
        botMemorySources: async () => ({
          places: [{ place: 'Pending Source', people: [] }],
          urls: []
        }),
        turnRanSince: async () => true,
        operationWindow: async () => {
          throw new Error('unused')
        }
      }),
      () => ({
        database: async (operation) => readJournalSqlDatabase(batchDb, operation)
      })
    )
    expect(await journal.turnsRanSince(['idle', 'active', 'pending'], 100, 9)).toEqual([
      'active',
      'pending'
    ])
    expect(await journal.turnsRanSince(['idle', 'active', 'pending'], 100, 1)).toEqual(['active'])
    expect(
      await journal.sourcesAfterMany([
        { sessionId: 'idle', after: 2 },
        { sessionId: 'active', after: null },
        { sessionId: 'pending', after: null }
      ])
    ).toEqual({
      places: [
        { place: 'Active Source', people: [] },
        { place: 'Pending Source', people: [] }
      ],
      urls: []
    })

    // Corrupt rows in one peer must not wipe labels from healthy peers in the same batch.
    batchDb
      .prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
        VALUES('corrupt','workspace','e3',1,1)`)
      .run()
    runJournalTransaction(batchDb, () => {
      writeRow('corrupt', 'e3', 1, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'corrupt' }],
        memorySource: 'Corrupt Source'
      })
      batchDb
        .prepare("UPDATE journal_items SET payload_json='{not-json' WHERE item_id='corrupt-1'")
        .run()
    })
    expect(
      await journal.sourcesAfterMany([
        { sessionId: 'corrupt', after: null },
        { sessionId: 'active', after: null }
      ])
    ).toEqual({
      places: [{ place: 'Active Source', people: [] }],
      urls: []
    })
  } finally {
    batchDb.close()
  }
})
