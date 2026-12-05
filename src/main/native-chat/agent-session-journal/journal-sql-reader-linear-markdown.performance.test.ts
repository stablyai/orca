import { afterEach, describe, expect, it, vi } from 'vitest'
import { LINEAR_PARSE_MIN_CHARS } from '../../../shared/markdown/markdown-stream-block-split'
import { messageFixture, target } from './journal-sql-message.test-fixture'

// Perf contract (PR #57377, STA-18626): journal-sql-reader startup, ordinary point reads, and
// normal/multi-block Find reads must not load @pierre/words/no-math or hast-util-from-html or
// decode inline WASM; an oversized (>4,000-char single block) Find loads and decodes them once.
const loadCounts = vi.hoisted(() => ({ words: 0, fromHtml: 0 }))

vi.mock('@pierre/words/no-math', async (importOriginal) => {
  loadCounts.words += 1
  return importOriginal()
})

vi.mock('hast-util-from-html', async (importOriginal) => {
  loadCounts.fromHtml += 1
  return importOriginal()
})

let fixture: ReturnType<typeof messageFixture> | null = null

afterEach(() => {
  fixture?.db.close()
  fixture = null
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('STA-18626 journal reader lazy linear-markdown loading contract', () => {
  it('loads neither @pierre/words/no-math nor hast-util-from-html until an oversized Find runs, then loads once', async () => {
    vi.resetModules()
    loadCounts.words = 0
    loadCounts.fromHtml = 0
    const atobSpy = vi.spyOn(globalThis, 'atob')

    const { readJournalSqlPoint } = await import('./journal-sql-point-read')

    expect(loadCounts.words).toBe(0)
    expect(loadCounts.fromHtml).toBe(0)
    expect(atobSpy).toHaveBeenCalledTimes(0)

    fixture = messageFixture()
    const seedMessage = (sequence: number, text: string) => {
      fixture!.seedItem({
        itemId: `m${sequence}`,
        revision: 1,
        sequence,
        observedAt: sequence,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text }],
          state: 'completed'
        },
        turnScope: { kind: 'thread' }
      })
      fixture!.db
        .prepare('UPDATE journal_chat_state SET last_sequence=? WHERE session_id=?')
        .run(sequence, target.sessionId)
    }

    const multiBlock = Array.from(
      { length: 16 },
      (_, index) => `Block ${index}: ${'alpha '.repeat(50)}`
    ).join('\n\n')
    expect(multiBlock.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)
    const oversizedOne = `**NeedleOne** ${'AV.VVx'.repeat(1_000)}`
    const oversizedTwo = `**NeedleTwo** ${'*a_b* '.repeat(1_000)}`
    expect(oversizedOne.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)
    expect(oversizedTwo.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)

    seedMessage(1, 'Small **needle** paragraph with `code`.')
    seedMessage(2, multiBlock)
    seedMessage(3, oversizedOne)
    seedMessage(4, oversizedTwo)

    // 1. Ordinary non-Find point reads must not load or decode the linear parser.
    const hasItems = await readJournalSqlPoint(fixture.db, {
      sessionId: target.sessionId,
      operation: { kind: 'has-items' }
    })
    expect(hasItems).toEqual({ kind: 'has-items', hasItems: true })
    const findRows = await readJournalSqlPoint(fixture.db, {
      sessionId: target.sessionId,
      operation: { kind: 'find-rows', after: null }
    })
    expect(findRows.kind).toBe('find-rows')
    expect(loadCounts.words).toBe(0)
    expect(loadCounts.fromHtml).toBe(0)
    expect(atobSpy).toHaveBeenCalledTimes(0)

    // 2. Normal and multi-block (<=4,000-char per block) Find reads stay off the linear parser.
    const normalFind = await readJournalSqlPoint(fixture.db, {
      sessionId: target.sessionId,
      operation: { kind: 'find-texts', itemIds: ['m1', 'm2'], foldedQuery: 'needle' }
    })
    expect(normalFind.kind).toBe('find-texts')
    if (normalFind.kind === 'find-texts') {
      expect(normalFind.texts).toHaveLength(2)
      expect('text' in normalFind.texts[0] ? normalFind.texts[0].text : '').toContain('needle')
      expect('text' in normalFind.texts[1] ? normalFind.texts[1].text : '').toContain('block 15')
    }
    expect(loadCounts.words).toBe(0)
    expect(loadCounts.fromHtml).toBe(0)
    expect(atobSpy).toHaveBeenCalledTimes(0)

    // 3. First oversized Find loads both modules and decodes WASM exactly once.
    const firstOversized = await readJournalSqlPoint(fixture.db, {
      sessionId: target.sessionId,
      operation: { kind: 'find-texts', itemIds: ['m3'], foldedQuery: 'needleone' }
    })
    expect(firstOversized.kind).toBe('find-texts')
    if (firstOversized.kind === 'find-texts') {
      expect('text' in firstOversized.texts[0] ? firstOversized.texts[0].text : '').toContain(
        'needleone'
      )
    }
    expect(loadCounts.words).toBe(1)
    expect(loadCounts.fromHtml).toBe(1)
    expect(atobSpy).toHaveBeenCalledTimes(1)

    // 4. Subsequent oversized Find reuses the loaded modules and decoded WASM bytes.
    const secondOversized = await readJournalSqlPoint(fixture.db, {
      sessionId: target.sessionId,
      operation: { kind: 'find-texts', itemIds: ['m4'], foldedQuery: 'needletwo' }
    })
    expect(secondOversized.kind).toBe('find-texts')
    if (secondOversized.kind === 'find-texts') {
      expect('text' in secondOversized.texts[0] ? secondOversized.texts[0].text : '').toContain(
        'needletwo'
      )
    }
    expect(loadCounts.words).toBe(1)
    expect(loadCounts.fromHtml).toBe(1)
    expect(atobSpy).toHaveBeenCalledTimes(1)
  })
})
