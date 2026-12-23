import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

describe('case mail store', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function openDatabase(): { db: OrchestrationDb; path: string } {
    const directory = mkdtempSync(join(tmpdir(), 'orca-case-mail-'))
    directories.push(directory)
    const path = join(directory, 'orchestration.db')
    return { db: new OrchestrationDb(path), path }
  }

  it('keeps one immutable chat per case and bot, unique per session, across reopen', () => {
    const { db, path } = openDatabase()
    try {
      expect(db.getCaseChat('case-1', 'bot-a')).toBeUndefined()
      expect(db.reserveCaseChat('case-1', 'bot-a', 'session-a')).toBe('session-a')
      expect(db.isCaseChatOpened('session-a')).toBe(false)
      expect(db.reserveCaseChat('case-1', 'bot-a', 'session-b')).toBe('session-a')
      expect(db.getCaseChat('case-1', 'bot-a')).toBe('session-a')
      expect(db.getCaseBinding('session-a')).toEqual({ caseId: 'case-1', botId: 'bot-a' })
      expect(db.getCaseBinding('session-b')).toBeUndefined()
      expect(() => db.reserveCaseChat('case-2', 'bot-b', 'session-a')).toThrow()
      expect(db.getCaseChat('case-2', 'bot-b')).toBeUndefined()
    } finally {
      db.close()
    }

    const reopened = new OrchestrationDb(path)
    try {
      expect(reopened.getCaseChat('case-1', 'bot-a')).toBe('session-a')
      expect(reopened.reserveCaseChat('case-1', 'bot-a', 'session-c')).toBe('session-a')
      expect(reopened.getCaseBinding('session-a')).toEqual({ caseId: 'case-1', botId: 'bot-a' })
      expect(reopened.isCaseChatOpened('session-a')).toBe(false)
      reopened.markCaseChatOpened('session-a')
      expect(reopened.isCaseChatOpened('session-a')).toBe(true)
    } finally {
      reopened.close()
    }
  })

  it('remembers that a chat was already opened even when the native record is no longer available', () => {
    const { db, path } = openDatabase()
    db.reserveCaseChat('case', 'bot', 'session')
    db.markCaseChatOpened('session')
    db.close()

    const reopened = new OrchestrationDb(path)
    try {
      expect(reopened.reserveCaseChat('case', 'bot', 'replacement')).toBe('session')
      expect(reopened.isCaseChatOpened('session')).toBe(true)
    } finally {
      reopened.close()
    }
  })

  it('records each action mail once and keeps strict mode on after reopen', () => {
    const { db, path } = openDatabase()
    try {
      expect(db.isCaseMailStrict()).toBe(false)
      db.recordCaseAction('case-1', 'bot-a', 'bot-b', 'action-1', 'message-1')
      expect(db.getCaseAction('case-1', 'bot-a', 'bot-b', 'action-1')).toBe('message-1')
      expect(() =>
        db.recordCaseAction('case-1', 'bot-a', 'bot-b', 'action-1', 'message-2')
      ).toThrow()
      expect(() =>
        db.recordCaseAction('case-1', 'bot-a', 'bot-b', 'action-2', 'message-1')
      ).toThrow()
      db.enableCaseMailStrict()
      db.enableCaseMailStrict()
      expect(db.isCaseMailStrict()).toBe(true)
    } finally {
      db.close()
    }

    const reopened = new OrchestrationDb(path)
    try {
      expect(reopened.getCaseAction('case-1', 'bot-a', 'bot-b', 'action-1')).toBe('message-1')
      expect(reopened.getCaseAction('case-1', 'bot-a', 'bot-b', 'action-2')).toBeUndefined()
      expect(reopened.isCaseMailStrict()).toBe(true)
      reopened.enableCaseMailStrict()
      expect(reopened.isCaseMailStrict()).toBe(true)
    } finally {
      reopened.close()
    }
  })
})
