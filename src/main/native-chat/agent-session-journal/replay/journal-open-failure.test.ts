import { expect, it } from 'vitest'
import { journalOpenRefusal } from './journal-open-failure'
import { journalSqlFailure, restoreJournalSqlFailure } from '../journal-sql-failure'
import { JournalSqlBatchError } from '../journal-sql-batch'
import { agentSessionReadHistoryRefusalParts } from '../../../../shared/agent-session/failures/agent-session-refusal-notice'

const sqliteError = (message: string, errcode: number) =>
  Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode })

// What an open receives once the writer's worker rejected a batch.
const fromWriter = (cause: Error) =>
  restoreJournalSqlFailure(journalSqlFailure(new JournalSqlBatchError('rolled-back', cause)))

it('an open the disk refused asks for space, and damage still reads as damage', () => {
  expect(journalOpenRefusal(fromWriter(sqliteError('database or disk is full', 13)))).toEqual(
    expect.objectContaining({
      code: 'agent_session_journal_unreadable',
      details: { reason: 'journalStorageFull' },
      message:
        'The disk on the computer running this chat is full. Free up space on that disk, then try again.'
    })
  )
  expect(
    journalOpenRefusal(Object.assign(new Error('write failed'), { cause: { code: 'ENOSPC' } }))
      .details
  ).toEqual({ reason: 'journalStorageFull' })
  expect(journalOpenRefusal(sqliteError('database disk image is malformed', 11)).details).toEqual({
    reason: 'journalCorrupt'
  })
  expect(journalOpenRefusal(new Error('busy')).details).toEqual({ reason: 'journalUnavailable' })
  // Desktop shows a Retry beside history notices; the step to free space must stay with it.
  const refusal = journalOpenRefusal(fromWriter(sqliteError('database or disk is full', 13)))
  expect(
    agentSessionReadHistoryRefusalParts(refusal.code, refusal.details, { retryControl: true })
  ).toContain('freeDiskSpace')
})

it('preserves bounded worker stack and SQLite errstr across worker failure round-trips', () => {
  const deepFrames = Array.from(
    { length: 24 },
    (_, i) => `    at workerFrame${i} (worker.js:${i}:1)`
  )
  const raw = Object.assign(new Error('unable to open database file'), {
    code: 'ERR_SQLITE_ERROR',
    errcode: 14,
    errstr: 'unable to open database file',
    stack: ['Error: unable to open database file', ...deepFrames].join('\n')
  })

  const restored = restoreJournalSqlFailure(journalSqlFailure(raw))
  expect('errstr' in restored ? restored.errstr : undefined).toBe('unable to open database file')
  expect('workerStack' in restored).toBe(false)
  expect(restored.stack).toContain('--- journal worker stack ---')
  expect(restored.stack).toContain('workerFrame0 (worker.js:0:1)')
  expect(restored.stack).not.toContain('workerFrame20')

  const wrapped = restoreJournalSqlFailure(
    journalSqlFailure(new JournalSqlBatchError('rolled-back', raw))
  )
  expect('errstr' in wrapped ? wrapped.errstr : undefined).toBe('unable to open database file')
  expect(wrapped.stack).toContain('--- journal worker stack ---')
  expect(wrapped.stack).toContain('workerFrame0 (worker.js:0:1)')
})
