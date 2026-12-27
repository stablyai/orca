import { expect, it } from 'vitest'
import { commandReceiptReadFailure } from './structured-agent-session-command-read-failure'

it('names a full disk when a command receipt cannot be read', () => {
  expect(
    commandReceiptReadFailure(
      Object.assign(new Error('unable to open database file'), { code: 'ENOSPC' })
    )
  ).toBe('journalStorageFull')
})

it('names a full disk from the numeric SQLite result code behind a read failure', () => {
  const cause = Object.assign(new Error('disk I/O error'), {
    code: 'ERR_SQLITE_ERROR',
    errcode: 13
  })
  expect(
    commandReceiptReadFailure(new Error('journal reader answered failed', { cause }))
  ).toBe('journalStorageFull')
})

it('leaves a read failure without storage evidence unknown', () => {
  expect(commandReceiptReadFailure(new Error('journal reader closed'))).toBe('unknown')
})
