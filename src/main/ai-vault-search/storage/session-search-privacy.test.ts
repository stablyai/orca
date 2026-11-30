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
const KEY_BODY = 'ORCATESTKEYBODY'
const PEM = [
  ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
  ...Array.from({ length: 30 }, (_unused, line) => `${KEY_BODY}${String(line).padStart(49, '0')}`),
  ['-----END', 'PRIVATE KEY-----'].join(' ')
].join('\n')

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
  const store = openStore(index.path, {
    excludedSessionIds: [],
    neverIndexSha256: [sha256(LISTED_WORD)]
  })
  // Long enough that the key block straddles the boundary between two stored chunks.
  const padded = `${'deploy '.repeat(1130)}\n${PEM}\nafter the key`
  indexSession(
    store,
    'redacted-session',
    [
      `deploy with ${GITHUB_TOKEN} and the password "${LISTED_WORD}", then SECRET_WORD=${LISTED_WORD}`,
      padded
    ],
    `use ${OPENAI_KEY} to deploy`
  )
  store.close()

  const bytes = await storedBytes(index.path)
  for (const secret of [GITHUB_TOKEN, OPENAI_KEY, LISTED_WORD, KEY_BODY]) {
    expect(bytes.includes(secret)).toBe(false)
  }

  const reopened = openStore(index.path, {
    excludedSessionIds: [],
    neverIndexSha256: [sha256(LISTED_WORD)]
  })
  expect(reopened.stateCounts().redactions).toBeGreaterThanOrEqual(5)
  const engine = new SessionSearchEngine(index.db)
  const result = engine.search({ query: 'deploy' })
  expect(result.hits).toHaveLength(1)
  const served = JSON.stringify(result.hits)
  expect(served).toContain('[redacted')
  for (const secret of [GITHUB_TOKEN, OPENAI_KEY, LISTED_WORD, KEY_BODY]) {
    expect(served.includes(secret)).toBe(false)
  }
  expect(engine.search({ query: LISTED_WORD }).hits).toHaveLength(0)
})

it('drops an excluded session when the index opens, never stores it again, and rereads once it is lifted', async () => {
  index = await openSessionSearchIndexFile('ss-privacy-exclude')
  const none = { excludedSessionIds: [], neverIndexSha256: [] }
  const first = openStore(index.path, none)
  indexSession(first, 'kept-session', ['needleword in a kept session'])
  indexSession(first, 'private-session', ['needleword in a private session'])
  first.close()

  const excluding = {
    excludedSessionIds: ['private-session'],
    neverIndexSha256: []
  }
  const second = openStore(index.path, excluding)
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
