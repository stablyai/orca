import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { readOpenCodeChildFacts } from './opencode-child-facts'

const directory = mkdtempSync(join(tmpdir(), 'orca-opencode-child-facts-'))
const dbPath = join(directory, 'opencode.db')

beforeAll(() => {
  const db = new SyncDatabase(dbPath)
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, model TEXT, tokens_input INTEGER,
      tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER,
      tokens_cache_write INTEGER);
    CREATE TABLE session_message (session_id TEXT, seq INTEGER, type TEXT, data TEXT);
    INSERT INTO session_v2 VALUES
      ('explicit', '{"id":"model-a","providerID":"p","variant":"high"}', 1001, 333, 7, 95000, 3659),
      ('fallback', NULL, 1, 0, 0, 0, 0),
      ('blank', '{"id":"model-b","providerID":"p","variant":"default"}', 0, 0, 0, 0, 0),
      ('corrupt', '{', 2, 0, 0, 0, 0);
    INSERT INTO session_message VALUES
      ('fallback', 1, 'assistant', '{"model":{"id":"model-old","providerID":"p"}}'),
      ('fallback', 2, 'assistant', '{"model":{"id":"model-new","providerID":"p"}}'),
      ('fallback', 3, 'assistant', '{'),
      ('fallback', 4, 'user', '{"model":{"id":"model-user","providerID":"p"}}');
  `)
  db.close()
})

afterAll(() => rmSync(directory, { recursive: true, force: true }))

it('reads each child’s model, chosen effort and token total, omitting what OpenCode lacks', () => {
  const sessionIds = ['explicit', 'fallback', 'blank', 'corrupt', 'missing']
  const facts = readOpenCodeChildFacts({ dbPath, sessionIds })
  expect(facts.toSorted((a, b) => a.sessionId.localeCompare(b.sessionId))).toEqual([
    { sessionId: 'blank', model: 'model-b' },
    { sessionId: 'corrupt', totalTokens: 2 },
    { sessionId: 'explicit', model: 'model-a', effort: 'high', totalTokens: 100_000 },
    { sessionId: 'fallback', model: 'model-new', totalTokens: 1 }
  ])
})

it('answers nothing for a database without OpenCode 2 sessions', () => {
  const older = join(directory, 'older.db')
  const db = new SyncDatabase(older)
  db.exec('CREATE TABLE session (id TEXT PRIMARY KEY)')
  db.close()
  expect(readOpenCodeChildFacts({ dbPath: older, sessionIds: ['explicit'] })).toEqual([])
})

it('reads every model form OpenCode 2 writers use, and the newest reply that names one', () => {
  const db = new SyncDatabase(dbPath)
  db.exec(`
    INSERT INTO session_v2 VALUES
      ('bare', 'model-c', 0, 0, 0, 0, 0),
      ('modelId', '{"providerID":"p","modelID":"model-d"}', 0, 0, 0, 0, 0),
      ('empty', '', 0, 0, 0, 0, 0),
      ('aborted', NULL, 0, 0, 0, 0, 0);
    INSERT INTO session_message VALUES
      ('empty', 1, 'assistant', '{"model":{"id":"model-e"}}'),
      ('aborted', 1, 'assistant', '{"model":{"id":"model-f"}}'),
      ('aborted', 2, 'assistant', '{}');
  `)
  db.close()
  const sessionIds = ['bare', 'modelId', 'empty', 'aborted']
  expect(
    Object.fromEntries(
      readOpenCodeChildFacts({ dbPath, sessionIds }).map((facts) => [facts.sessionId, facts.model])
    )
  ).toEqual({ bare: 'model-c', modelId: 'model-d', empty: 'model-e', aborted: 'model-f' })
})

it('keeps the model on a session table that has no token totals', () => {
  const unmetered = join(directory, 'unmetered.db')
  const db = new SyncDatabase(unmetered)
  db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, model TEXT);
    INSERT INTO session_v2 VALUES ('child', '{"id":"model-a"}');`)
  db.close()
  expect(readOpenCodeChildFacts({ dbPath: unmetered, sessionIds: ['child'] })).toEqual([
    { sessionId: 'child', model: 'model-a' }
  ])
})

it('fails, rather than answering nothing, for a database that is not there', () => {
  const absent = join(directory, 'absent.db')
  expect(() => readOpenCodeChildFacts({ dbPath: absent, sessionIds: ['child'] })).toThrow()
})
