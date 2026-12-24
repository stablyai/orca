// Only a run its host is certain about may leave the Threads list: anything else stays in it.
import { expect, it } from 'vitest'
import { JOURNAL_ASYNC_QUESTION_INDEXES } from '../../native-chat/agent-session-journal/database/journal-async-question-index'
import { messageFixture } from '../../native-chat/agent-session-journal/journal-sql-message.test-fixture'
import { readJournalSqlSinglePromptChats } from '../../native-chat/agent-session-journal/journal-sql-run-only-chats'
import { TerminalRunFactsRegister } from '../../runtime/terminal/lifecycle/terminal-run-facts'
import { untouchedFinishedRuns } from './untouched-finished-runs'

const scheduled = {
  automationId: 'hourly',
  status: 'completed',
  trigger: 'scheduled',
  createdAt: 9
}
const terminal = { ...scheduled, terminalPaneKey: 'tab:leaf', terminalPtyId: 'pty' }

function named(run: object, { typed = '', reuseSession = false } = {}): Promise<string[]> {
  const terminalRunFacts = new TerminalRunFactsRegister()
  terminalRunFacts.recordSpawnCommit({ id: 'pty', incarnationId: 'one' })
  terminalRunFacts.recordInput('pty', 'driving', typed || '\x1b[<35;10;5M')
  const runtime = {
    listAutomations: () => [{ id: 'hourly', reuseSession }],
    listAutomationRuns: () => [run],
    terminalRunFacts
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only these fields.
  return untouchedFinishedRuns(runtime as never, 9, async (ids) => [...ids])
}

it('names only a new scheduled run that completed in its own session and nobody wrote in', async () => {
  // Looking at a terminal can move the pointer over it.
  expect(await named(terminal)).toEqual(['tab:leaf'])
  expect(await named(terminal, { typed: 'also the docs\r' })).toEqual([])
  expect(await named({ ...terminal, terminalPtyId: 'unknown' })).toEqual([])
  for (const run of [terminal, { ...scheduled, chatSessionId: 'chat' }]) {
    expect(await named(run)).toHaveLength(1)
    expect(await named(run, { reuseSession: true })).toEqual([])
    for (const other of [
      { status: 'dispatch_failed' },
      { status: 'dispatched' },
      { trigger: 'manual' },
      { createdAt: 8 }
    ]) {
      expect(await named({ ...run, ...other })).toEqual([])
    }
  }
})

it('counts a chat as untouched while its only message from a person is the run’s own', () => {
  const { db, seedItem, seedSend } = messageFixture()
  db.exec(JOURNAL_ASYNC_QUESTION_INDEXES)
  const write = (sequence: number, byAgent = false) =>
    seedItem({
      itemId: `m${sequence}`,
      revision: 0,
      sequence,
      observedAt: sequence,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'message',
        role: 'user',
        blocks: [],
        ...(byAgent && { from: { kind: 'agent', senders: [], orchestration: null } })
      }
    })
  seedSend()
  write(8, true)
  expect(readJournalSqlSinglePromptChats(db, ['chat', 'other'])).toEqual(['chat'])
  write(9)
  expect(readJournalSqlSinglePromptChats(db, ['chat'])).toEqual([])
})
