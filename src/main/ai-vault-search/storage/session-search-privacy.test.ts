import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterEach, expect, it } from 'vitest'
import { SessionSearchEngine } from '../query/session-search-engine'
import { PARTIAL_FILE_CURSOR } from './session-search-file-cursor'
import {
  openSessionSearchIndexFile,
  syntheticCandidate,
  syntheticSession,
  type SessionSearchIndexFile
} from './session-search-index-test-fixture'
import type { SessionSearchPrivacyLists } from './session-search-privacy'
import { SessionSearchStore } from './session-search-store'

// Built at run time so the fixture itself never carries a credential-shaped literal.
const GITHUB_TOKEN = ['gh', 'p_', 'Z'.repeat(36)].join('')
const OPENAI_KEY = ['sk', '-', 'Q'.repeat(40)].join('')
const LISTED_WORD = 'orchid-lantern-42'
const LONG_LISTED_WORD = 'q'.repeat(600)
const GENERIC_VALUE = 'zebra-quartz-77'
const KEY_BODY = 'ORCATESTKEYBODY'
// About 19,500 characters, so the block spans three stored chunks.
const PEM = [
  ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
  ...Array.from({ length: 300 }, (_unused, line) => `${KEY_BODY}${String(line).padStart(49, '0')}`),
  ['-----END', 'PRIVATE KEY-----'].join(' ')
].join('\n')
const SECRETS = [GITHUB_TOKEN, OPENAI_KEY, LISTED_WORD, LONG_LISTED_WORD, GENERIC_VALUE, KEY_BODY]
const LISTING = {
  excludedSessionIds: [],
  // A listed credential key must not shield its value from credential redaction.
  neverIndexSha256: [sha256(LISTED_WORD), sha256(LONG_LISTED_WORD), sha256('password')]
}

let index: SessionSearchIndexFile | null = null
const stores: SessionSearchStore[] = []

afterEach(async () => {
  for (const store of stores.splice(0)) {
    store.close()
  }
  await index?.close()
  index = null
})

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function openStore(path: string, privacy: SessionSearchPrivacyLists): SessionSearchStore {
  const store = new SessionSearchStore(
    path,
    (error) => {
      throw error
    },
    () => undefined,
    privacy
  )
  stores.push(store)
  return store
}

function indexSession(
  store: SessionSearchStore,
  sessionId: string,
  texts: string[],
  title = 'fixture session'
): void {
  const path = `/transcripts/${sessionId}.jsonl`
  const write = store.beginWrite(syntheticCandidate({ path }), 'replace', 0)!
  for (const text of texts) {
    write.add({ role: 'user', text, timestamp: null })
  }
  expect(
    write.commit({
      session: syntheticSession({ sessionId, title, filePath: path }),
      byteOffset: 4096,
      incomplete: false
    })
  ).toBe(true)
}

async function storedBytes(path: string): Promise<string> {
  const files = await Promise.all(
    ['', '-wal'].map((suffix) => readFile(`${path}${suffix}`).catch(() => Buffer.alloc(0)))
  )
  return Buffer.concat(files).toString('latin1')
}

it('never stores a credential or a listed word, in messages, titles or results', async () => {
  index = await openSessionSearchIndexFile('ss-privacy-redact')
  const store = openStore(index.path, LISTING)
  // The 8,000-character row cut falls right after the label, so only its value starts the next row.
  const splitLabel = `${'x'.repeat(7989)} password: ${GENERIC_VALUE} deploy`
  indexSession(
    store,
    'redacted-session',
    [
      `deploy with ${GITHUB_TOKEN} and "${LISTED_WORD}", ${LISTED_WORD}:${LISTED_WORD}`,
      `then SECRET_WORD=${LISTED_WORD}`,
      `Use password=${GENERIC_VALUE} for deploy`,
      `${'deploy '.repeat(1130)}\n${PEM}\nafter the key`,
      splitLabel
    ],
    `use ${OPENAI_KEY} to deploy ${LONG_LISTED_WORD}`
  )
  store.close()

  const bytes = await storedBytes(index.path)
  for (const secret of SECRETS) {
    expect(bytes.includes(secret)).toBe(false)
  }

  const reopened = openStore(index.path, LISTING)
  expect(reopened.stateCounts().redactions).toBeGreaterThanOrEqual(5)
  const engine = new SessionSearchEngine(index.db)
  const result = engine.search({ query: 'deploy' })
  expect(result.hits).toHaveLength(1)
  const served = JSON.stringify(result.hits)
  expect(served).toContain('[redacted')
  for (const secret of SECRETS) {
    expect(served.includes(secret)).toBe(false)
  }
  expect(engine.search({ query: LISTED_WORD }).hits).toHaveLength(0)
})

it('drops an excluded session when the index opens, never stores it again, and rereads once it is lifted', async () => {
  index = await openSessionSearchIndexFile('ss-privacy-exclude')
  const none = { excludedSessionIds: [], neverIndexSha256: [] }
  const first = openStore(index.path, none)
  indexSession(first, 'kept-session', ['needleword in a kept session'])
  indexSession(first, 'private-session', ['needleword in a privatemarker session'])
  first.close()

  const excluding = {
    excludedSessionIds: ['private-session'],
    neverIndexSha256: []
  }
  const second = openStore(index.path, excluding)
  expect((await storedBytes(index.path)).includes('privatemarker')).toBe(false)
  const engine = new SessionSearchEngine(index.db)
  expect(engine.search({ query: 'needleword' }).hits.map((hit) => hit.sessionId)).toEqual([
    'kept-session'
  ])
  const sessionIds = () =>
    index!.db
      .prepare('SELECT session_id FROM sessions ORDER BY session_id')
      .all()
      .map((row) => row.session_id)
  expect(sessionIds()).toEqual(['kept-session'])

  indexSession(second, 'private-session', ['needleword written again'])
  expect(sessionIds()).toEqual(['kept-session'])
  expect(
    index.db
      .prepare('SELECT session_row_id FROM files WHERE path = ?')
      .get('/transcripts/private-session.jsonl')
  ).toEqual({ session_row_id: null })
  second.close()

  openStore(index.path, none)
  const offsets = index.db.prepare('SELECT DISTINCT byte_offset FROM files').all()
  expect(offsets).toEqual([{ byte_offset: PARTIAL_FILE_CURSOR }])
})

it('removes text a newly listed hash names before any search can reach it', async () => {
  index = await openSessionSearchIndexFile('ss-privacy-listed-later')
  const first = openStore(index.path, { excludedSessionIds: [], neverIndexSha256: [] })
  indexSession(first, 'earlier-session', [`deploy notes mention ${LISTED_WORD}`])
  first.close()
  expect((await storedBytes(index.path)).includes(LISTED_WORD)).toBe(true)

  openStore(index.path, { excludedSessionIds: [], neverIndexSha256: [sha256(LISTED_WORD)] })
  expect(new SessionSearchEngine(index.db).search({ query: LISTED_WORD }).hits).toHaveLength(0)
  expect((await storedBytes(index.path)).includes(LISTED_WORD)).toBe(false)
  expect(index.db.prepare('SELECT DISTINCT byte_offset FROM files').all()).toEqual([
    { byte_offset: PARTIAL_FILE_CURSOR }
  ])
})

it('retries the WAL truncation a purge needs until one completes', async () => {
  index = await openSessionSearchIndexFile('ss-privacy-checkpoint')
  const first = openStore(index.path, { excludedSessionIds: [], neverIndexSha256: [] })
  indexSession(first, 'earlier-session', [`deploy notes mention ${LISTED_WORD}`])
  first.close()
  const pending = () =>
    index!.db.prepare("SELECT value FROM meta WHERE key = 'privacy_wal_checkpoint_pending'").get()
  const listing = { excludedSessionIds: [], neverIndexSha256: [sha256(LISTED_WORD)] }

  // A reader holding its snapshot keeps the checkpoint from truncating the WAL.
  index.db.exec('BEGIN')
  index.db.prepare('SELECT count(*) FROM sessions').get()
  openStore(index.path, listing).close()
  index.db.exec('COMMIT')
  expect(pending()).toEqual({ value: '1' })

  openStore(index.path, listing)
  expect(pending()).toBeUndefined()
  expect((await storedBytes(index.path)).includes(LISTED_WORD)).toBe(false)
})
