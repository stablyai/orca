import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import {
  createResumeHarness,
  type ResumeHarness
} from '../scanner-fixtures/session-resume-point-fixtures'
import { SessionParseCacheDatabase } from './session-parse-cache-database'
import { withSessionParseCacheDatabase } from './session-parse-cache-persistence'

const REPAIR_KEY = 'codex_request_context_rows_version'
// What the scanner cached before it unwrapped requests: the context, normalized onto one line.
const STALE_TITLE = '# Chrome tabs: - [Docs](https://example.com/docs) question 0'

let harness: ResumeHarness

beforeEach(async () => {
  harness = await createResumeHarness()
})

afterEach(async () => {
  await harness.dispose()
})

function rewriteCachedTitles(title: string): number {
  return withSessionParseCacheDatabase((db) => {
    let rewritten = 0
    for (const [table, column] of [
      ['rows', 'session'],
      ['resume_points', 'snapshot']
    ] as const) {
      rewritten += Number(
        db
          .prepare(`UPDATE ${table} SET ${column} = replace(${column}, ?, ?)`)
          .run('"title":"question 0"', `"title":"${title}"`).changes
      )
    }
    db.prepare('DELETE FROM meta WHERE key = ?').run(REPAIR_KEY)
    return rewritten
  }, 0)
}

it('reparses a large Codex rollout whose cached row and resume point kept the context', async () => {
  await harness.scan()
  await harness.restart()
  expect(rewriteCachedTitles(STALE_TITLE)).toBe(2)

  await harness.restart()
  const repaired = await harness.scan()
  // A resume point outliving its repaired row would restore the stale title incrementally.
  expect(repaired.stats).toMatchObject({ fullParses: 1, incremental: 0 })
  expect(repaired.result.sessions[0]?.title).toBe('question 0')

  await harness.restart()
  expect((await harness.scan()).stats).toMatchObject({ fullParses: 0 })
})

it('drops only Codex rows whose title, last prompt or user preview opens with context', async () => {
  const clean = (await harness.scan()).result.sessions[0]
  if (!clean) {
    throw new Error('expected a scanned session')
  }
  const stale = {
    '/title.jsonl': { ...clean, title: STALE_TITLE },
    '/last-prompt.jsonl': {
      ...clean,
      lastUserPrompt:
        '<page-comment-context> The header overlaps </page-comment-context> question 0'
    },
    '/preview.jsonl': {
      ...clean,
      previewMessages: [
        {
          role: 'user' as const,
          text: '# Context from my IDE setup: ## Active file: a.rs',
          timestamp: null
        },
        ...clean.previewMessages
      ]
    },
    '/claude.jsonl': { ...clean, agent: 'claude' as const, title: STALE_TITLE }
  }
  const cachePath = join(harness.root, 'repair-cache.sqlite')
  const cache = new SessionParseCacheDatabase(cachePath)
  cache.write(
    [...Object.entries(stale), ['/clean.jsonl', clean] as const].map(
      ([path, session]) =>
        [path, { mtimeMs: 1, sizeBytes: 1, platform: 'darwin', session }] as const
    ),
    1
  )
  cache.close()
  const raw = new Database(cachePath)
  raw.prepare('DELETE FROM meta WHERE key = ?').run(REPAIR_KEY)
  raw.close()

  new SessionParseCacheDatabase(cachePath).close()
  const repaired = new Database(cachePath)
  try {
    expect(repaired.prepare('SELECT path FROM rows ORDER BY path').all()).toEqual([
      { path: '/claude.jsonl' },
      { path: '/clean.jsonl' }
    ])
  } finally {
    repaired.close()
  }
})
