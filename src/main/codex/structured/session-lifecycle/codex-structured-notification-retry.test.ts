import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexJournalTranslationAdmission } from '../journal/codex-structured-journal-contracts'
import { createCodexStructuredNotificationRetry } from './codex-structured-notification-retry'

const BACKPRESSURE: CodexJournalTranslationAdmission = { accepted: false, reason: 'backpressure' }

// Like the record reader, resuming hands already-read frames on before reading more.
function codexReader(admissions: CodexJournalTranslationAdmission[]) {
  let paused = false
  const buffered: string[] = []
  const translated: string[] = []
  const connection: CodexAppServerConnection = {
    pid: undefined,
    closed: false,
    request: () => Promise.reject(new Error('Unexpected request')),
    notify: () => {},
    respond: () => true,
    respondWithError: () => {},
    close: () => Promise.resolve(true),
    pauseReading: () => {
      paused = true
    },
    resumeReading: () => {
      paused = false
      let method: string | undefined
      while (!paused && (method = buffered.shift())) {
        retries.handle('s1', method, {})
      }
    }
  }
  const session = { connection, ended: false }
  const retries = createCodexStructuredNotificationRetry({
    sessionFor: () => session,
    translate: (_sessionId, _session, method) => {
      const admission = admissions.shift() ?? { accepted: true }
      if (admission.accepted) {
        translated.push(method)
      }
      return admission
    }
  })
  return { connection, retries, buffered, translated, paused: () => paused }
}

describe('createCodexStructuredNotificationRetry', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps replay behind a refused echo until admission, including synchronous retry', async () => {
    const { retries, translated } = codexReader([BACKPRESSURE, BACKPRESSURE])
    retries.handle('s1', 'item/started', {})
    const beforeRecovery = retries.drained('s1').then(() => [...translated])
    await Promise.resolve()
    retries.handle('s1', 'turn/completed', {})
    expect(await beforeRecovery).toEqual(['item/started', 'turn/completed'])
    const other = codexReader([BACKPRESSURE, BACKPRESSURE])
    other.retries.handle('s1', 'item/started', {})
    const cleared = other.retries.drained('s1')
    other.retries.clear('s1', other.connection)
    await expect(cleared).rejects.toThrow('closed before admission')
  })

  it('resumes reading once a timer-driven retry drains the queue', () => {
    vi.useFakeTimers()
    const reader = codexReader([BACKPRESSURE, BACKPRESSURE])
    reader.retries.handle('s1', 'n1', {})
    expect(reader.paused()).toBe(true)

    vi.advanceTimersByTime(25)

    expect(reader.translated).toEqual(['n1'])
    expect(reader.paused()).toBe(false)
  })

  it('drains owed notifications before a journal release hands on buffered frames', () => {
    vi.useFakeTimers()
    const reader = codexReader([BACKPRESSURE, BACKPRESSURE])
    const journal = reader.retries.readingControl('s1', reader.connection)
    journal.pauseReading()
    reader.retries.handle('s1', 'n1', {})
    reader.buffered.push('n2')

    journal.resumeReading()

    expect(reader.translated).toEqual(['n1', 'n2'])
    expect(reader.paused()).toBe(false)
  })

  it('keeps reading paused while the journal still holds it', () => {
    vi.useFakeTimers()
    const reader = codexReader([BACKPRESSURE, BACKPRESSURE])
    const journal = reader.retries.readingControl('s1', reader.connection)
    journal.pauseReading()
    reader.retries.handle('s1', 'n1', {})

    vi.advanceTimersByTime(25)
    expect(reader.translated).toEqual(['n1'])
    expect(reader.paused()).toBe(true)

    journal.resumeReading()
    expect(reader.paused()).toBe(false)
  })
})
