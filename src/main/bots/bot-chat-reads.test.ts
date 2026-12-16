import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runJournalTransaction } from '../native-chat/agent-session-journal/database/journal-database'
import { writeJournalDomainCurrentItem } from '../native-chat/agent-session-journal/journal-domain-current-item'
import {
  readJournalDomainOperationWindow,
  type JournalOperationWindowAnchors
} from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import { botChatJournal, botChatReads } from './bot-chat-reads'
import { ownerChatLines } from './bot-memory-tidy-up'
import { NO_BOT_MEMORY_SOURCES } from './bot-turn-rows'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/journal-domain-item'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { codexTurnLifecycleIdentity } from '../codex/structured/journal/codex-structured-journal-translation-turns'

const target = { sessionId: 'chat', epoch: 'epoch' }
let db: Database.Database | null = null
const dirs: string[] = []
afterEach(() => {
  db?.close()
  db = null
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async (anchors: JournalOperationWindowAnchors) =>
        readJournalDomainOperationWindow(
          new JournalSqlScope(db!, target.sessionId, target.epoch),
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
  db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`).run(rows.length)
  runJournalTransaction(db, () => {
    for (const [index, [itemId, body, turnScope]] of rows.entries()) {
      const item = { itemId, revision: 1, sequence: index + 1, observedAt: 10, body, turnScope }
      writeJournalDomainCurrentItem(db!, target, { item, hidden: false, ownerFence: 1 })
    }
  })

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

it('reads a real SQLite peer latest turn without hitting submissions or returning prior turns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-reads-'))
  dirs.push(dir)
  db = new Database(join(dir, 'journal.sqlite'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`).run()
  const facts = {
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'host',
      agent: 'codex' as const,
      providerHandle: codexProviderHandle('thread')
    }
  }
  let now = 1_800_000_000_000
  const addTurn = (index: number, state: 'completed' | 'running') => {
    const id = `m${index}`
    const turn = codexTurnLifecycleIdentity('chat', `t${index}`)
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: `turn ${index}` }]
    }
    applyJournalDomainSubmission(
      db!,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: id,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat', body),
          fence: 1,
          origin: 'client',
          source: { kind: 'user' },
          handoverRecorded: true
        }
      },
      facts,
      now++
    )
    applyJournalDomainDispatch(
      db!,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId: id,
          fence: 1,
          state: 'accepted',
          providerIdentity: null,
          answeredInTurn: { turn, via: 'start' }
        }
      },
      now++
    )
    applyJournalDomainItem(
      db!,
      target,
      {
        kind: 'item',
        identity: turn,
        body: {
          kind: 'turn',
          turnId: `t${index}`,
          state,
          userItemId: agentJournalSubmissionKey(id)
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
    applyJournalDomainItem(
      db!,
      target,
      {
        kind: 'item',
        identity: { provider: 'codex', threadId: 'thread', turnId: `t${index}`, ordinal: 1 },
        body: {
          kind: 'tool-call',
          name: 'Edit',
          input: { file_path: 'MEMORY.md', new_string: `- fact ${index}` },
          state: 'completed'
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  }
  runJournalTransaction(db, () => {
    addTurn(1, 'completed')
    addTurn(2, 'running')
  })

  let submissionQueries = 0
  const prepare = db.prepare.bind(db)
  db.prepare = (sql: string) => {
    if (sql.includes('journal_submission_attempts')) {
      submissionQueries += 1
    }
    return prepare(sql)
  }
  const journal = botChatJournal(async () => ({
    botMemorySources: async () => NO_BOT_MEMORY_SOURCES,
    turnRanSince: async () => true,
    operationWindow: async (anchors) =>
      readJournalDomainOperationWindow(
        new JournalSqlScope(db!, target.sessionId, target.epoch),
        anchors
      )
  }))
  const items = await journal.latestTurn('chat')
  expect(submissionQueries).toBe(0)
  expect(items.map((item) => item.body.kind)).toEqual(['turn', 'tool-call'])
  expect(items[0]?.body.kind === 'turn' && items[0].body.turnId).toBe('t2')
})
