// Only a run its host is certain about may leave the Threads list: anything else stays in it.
import { expect, it } from 'vitest'
import { JOURNAL_ASYNC_QUESTION_INDEXES } from '../../native-chat/agent-session-journal/database/journal-async-question-index'
import { messageFixture } from '../../native-chat/agent-session-journal/journal-sql-message.test-fixture'
import { readJournalSqlDatabase } from '../../native-chat/agent-session-journal/journal-sql-database-read'
import { readJournalSqlPoint } from '../../native-chat/agent-session-journal/journal-sql-point-read'
import { TerminalRunFactsRegister } from '../../runtime/terminal/lifecycle/terminal-run-facts'
import { listRunEnds, noteRunEnd } from './run-ends'

const { db, seedItem, seedSend } = messageFixture()
const readers = {
  point: async (read: never) => readJournalSqlPoint(db, read),
  database: async (read: never) => readJournalSqlDatabase(db, read)
}
let panes = 0

async function counts(run: object, { typed = '', reuseSession = false, outcome = 'success' } = {}) {
  const terminalRunFacts = new TerminalRunFactsRegister()
  terminalRunFacts.recordSpawnCommit({ id: 'pty', incarnationId: 'one' })
  // Looking at a terminal can move the pointer over it.
  terminalRunFacts.recordInput('pty', 'driving', typed || '\x1b[<35;10;5M')
  const runtime = {
    listAutomations: () => [{ id: 'hourly', reuseSession }],
    getAgentStatusRowsForPane: () => [{ state: 'done', mainAgent: { state: 'done', outcome } }],
    terminalRunFacts
  }
  const pane = `${(panes += 1)}`
  const ended = { status: 'completed', trigger: 'scheduled', terminalPaneKey: pane, ...run }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only these fields.
  noteRunEnd(runtime as never, { automationId: 'hourly', ...ended } as never, readers as never)
  const ends = await listRunEnds()
  return 'chatSessionId' in run ? 'chat' in ends : pane in ends
}

const terminal = { terminalPtyId: 'pty' }
const chat = { chatSessionId: 'chat' }

it('keeps the end of a scheduled run that ended well in its own terminal and nobody wrote in', async () => {
  expect(await counts(terminal)).toBe(true)
  expect(await counts(terminal, { reuseSession: true })).toBe(false)
  expect(await counts(terminal, { typed: 'also the docs\r' })).toBe(false)
  expect(await counts(terminal, { outcome: 'failure' })).toBe(false)
  expect(await counts({ terminalPtyId: 'unknown' })).toBe(false)
  expect(await counts({ ...terminal, status: 'dispatch_failed' })).toBe(false)
  expect(await counts({ ...terminal, trigger: 'manual' })).toBe(false)
})

it('keeps the end of a chat run while its message is alone, none waits and nothing was asked', async () => {
  db.exec(JOURNAL_ASYNC_QUESTION_INDEXES)
  seedSend()
  expect(await counts(chat)).toBe(true)
  db.exec(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,payload_json)
    VALUES('chat','epoch','queued',0,'waiting',0,'{"body":{"kind":"message","role":"user","blocks":[]}}')`)
  expect(await counts(chat)).toBe(false)
  db.exec('DELETE FROM journal_queue_cards')
  const ask = { type: 'tool-call' as const, name: 'request_user_input_async', input: {} }
  seedItem({
    itemId: 'ask',
    revision: 0,
    sequence: 8,
    observedAt: 8,
    turnScope: { kind: 'thread' },
    body: { kind: 'message', role: 'assistant', blocks: [ask] }
  })
  expect(await counts(chat)).toBe(false)
  db.exec(
    `DELETE FROM journal_items; UPDATE journal_submission_attempts SET message_id='first',item_id='first',ordinal=99`
  )
  expect(await counts(chat)).toBe(true)
  seedSend()
  expect(await counts(chat)).toBe(false)
})
