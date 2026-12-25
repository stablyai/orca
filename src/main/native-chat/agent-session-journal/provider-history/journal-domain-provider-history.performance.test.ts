import {
  collectProviderHistory,
  JournalProviderHistoryPages
} from './journal-provider-history-pages'
import { journalReaderReplyExceedsLimit } from '../sql-reader/journal-sql-reader-reply-limit'
import type { JournalSqlReaderOperation } from '../journal-sql-reader-protocol'
import { expect, it, vi } from 'vitest'

// #69570: a single reply containing all imported IDs can permanently block catch-up.
it('keeps each history page below the real reader limit without dropping identities', async () => {
  const ids = new Set(Array.from({ length: 34000 }, (_, i) => String(i).padStart(1000, '界')))
  const pages = new JournalProviderHistoryPages()
  let id = 0
  const reader = {
    request: async (op: JournalSqlReaderOperation) => {
      if (op.kind !== 'history-page' && op.kind !== 'history-release') {
        throw new Error('unexpected operation')
      }
      const reply = pages.next(++id, op)
      expect(journalReaderReplyExceedsLimit(reply)).toBe(false)
      return reply
    }
  }
  const result = { kind: 'pi-history', history: { accounted: ids, ownWorkSequence: 8 } } as const
  const operation = {
    kind: 'point',
    request: { sessionId: 'chat', operation: { kind: 'pi-history', lineage: ['s'] } }
  } as const
  expect(journalReaderReplyExceedsLimit({ type: 'point', id: 1, result })).toBe(true)
  const first = pages.start(++id, result)
  expect(first.type).toBe('history-page')
  expect(journalReaderReplyExceedsLimit(first)).toBe(false)
  const replay = { kind: 'history-page', cursor: id, index: 0 } as const
  expect(() => pages.next(2, replay)).toThrow('invalid history page cursor')
  const initial = { id, result: Promise.resolve(first) }
  const reply = await collectProviderHistory(reader, operation, initial)
  if (reply.type !== 'point' || reply.result.kind !== 'pi-history') {
    throw new Error('missing history')
  }
  const { accounted, ownWorkSequence } = reply.result.history
  expect(ownWorkSequence).toBe(8)
  expect(accounted.size).toBe(ids.size)
  expect([...ids].every((key) => accounted.has(key))).toBe(true)
  const helpers = new Map([
    ['a', null],
    ['b', 'a']
  ])
  const providerHandle = { kind: 'codex', threadId: 't' }
  const copy = { version: 1, kind: 'native_copy', unit: 'codex-turn', agent: 'codex' }
  const origin = { providerHandle, raw: { ...copy, providerHandle, ids: ['one', ...ids, 'one'] } }
  const codex = pages.start(++id, {
    kind: 'codex-history',
    history: {
      epoch: 'epoch',
      known: ids,
      origin,
      nativePromptKeys: new Set(),
      latest: null,
      latestPosition: null,
      hasRows: true,
      importedAt: null,
      unresolvedOrigin: false,
      workingHelpers: helpers
    }
  })
  expect(codex.type).toBe('history-page')
  const merged = await collectProviderHistory(
    reader,
    {
      kind: 'point',
      request: {
        sessionId: 'chat',
        operation: { kind: 'codex-history', threadId: 't', helper: false, helperCards: true }
      }
    },
    { id, result: Promise.resolve(codex) }
  )
  if (merged.type !== 'point' || merged.result.kind !== 'codex-history') {
    throw new Error('missing history')
  }
  expect(merged.result.history.origin).toEqual(origin)
  expect(merged.result.history.known.size).toBe(ids.size)
  expect(merged.result.history.workingHelpers).toEqual(helpers)
  const cursor = ++id
  const pending = pages.start(cursor, result)
  const aborted = { id: cursor, result: Promise.resolve(pending) }
  await expect(
    collectProviderHistory(reader, operation, aborted, AbortSignal.abort())
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(() => pages.next(++id, { kind: 'history-page', cursor, index: 1 })).toThrow(
    'invalid history page cursor'
  )
  vi.useFakeTimers()
  try {
    pages.start(++id, result)
    vi.advanceTimersByTime(60001)
    expect(() => pages.next(id + 1, { kind: 'history-page', cursor: id, index: 1 })).toThrow(
      'invalid history page cursor'
    )
  } finally {
    vi.useRealTimers()
  }
})
