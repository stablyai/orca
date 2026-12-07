import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { discoverAiVaultSessionSources } from '../../ai-vault/discovery/session-scanner-source-discovery'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import SyncDatabase from '../../sqlite/sync-database'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchEngine } from '../query/session-search-engine'
import { SessionSearchStore } from '../storage/session-search-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import {
  openSessionSearchIndexerHarness,
  type SessionSearchIndexerHarness
} from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'
import {
  CODEX_ROLLOUT_FILE,
  CODEX_SESSION_ID,
  codexRolloutLines
} from './session-search-transcript-fixtures'

const EXTRA_SESSION_ID = '019f0000-2222-7333-8444-555555555555'
const EXTRA_ROLLOUT_FILE = `rollout-2026-05-02T11-00-00-${EXTRA_SESSION_ID}.jsonl`

let harness: SessionSearchIndexerHarness
let store: SessionSearchStore
let db: SyncDatabase
let engine: SessionSearchEngine

beforeEach(async () => {
  harness = await openSessionSearchIndexerHarness('ss-archived-codex')
  await mkdir(dirname(harness.databasePath), { recursive: true })
  store = new SessionSearchStore(harness.databasePath)
  db = new SyncDatabase(harness.databasePath, { readonly: true })
  engine = new SessionSearchEngine(db)
  registerSessionSearchIndexConsumer(store)
})

afterEach(async () => {
  resetTranscriptConsumersForTests()
  db.close()
  store.close()
  await harness.cleanup()
})

async function writeCodexRollout(
  filePath: string,
  sessionId: string,
  prompt: string
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const lines = codexRolloutLines(['echo', 'ok'], 'ok', prompt).map((line) =>
    line.replace(CODEX_SESSION_ID, sessionId)
  )
  await writeFile(filePath, `${lines.join('\n')}\n`)
}

it('indexes archived Codex chats with their saved titles while keeping browse discovery on active sessions', async () => {
  const defaultHome = join(harness.root, 'codex-default')
  const extraHome = join(harness.root, 'codex-extra')
  const archivedDefault = join(defaultHome, 'archived_sessions', CODEX_ROLLOUT_FILE)
  const archivedExtra = join(extraHome, 'archived_sessions', EXTRA_ROLLOUT_FILE)
  await writeCodexRollout(archivedDefault, CODEX_SESSION_ID, 'OrcaSessionHistorySearch default')
  await writeCodexRollout(archivedExtra, EXTRA_SESSION_ID, 'OrcaSessionHistorySearch extra')
  await writeFile(
    join(defaultHome, 'session_index.jsonl'),
    `${JSON.stringify({ id: CODEX_SESSION_ID, thread_name: 'Archived Codex Title' })}\n`
  )

  const roots = {
    ...harness.roots,
    codexSessionsDir: join(defaultHome, 'sessions'),
    defaultCodexHomeDir: defaultHome,
    additionalCodexSessionsDirs: [join(extraHome, 'sessions')]
  }

  const browse = await discoverAiVaultSessionSources({
    options: roots,
    limitPerAgent: 50,
    issues: []
  })
  expect(browse.filter((entry) => entry.agent === 'codex').flatMap((entry) => entry.files)).toEqual(
    []
  )

  await runSessionSearchPass({
    store,
    roots,
    full: true,
    recentPerAgent: Number.POSITIVE_INFINITY,
    listings: new SessionSearchDirectoryListings()
  })

  const hits = engine.search({ query: 'OrcaSessionHistorySearch' }).hits
  expect(
    hits.map((hit) => ({
      sessionId: hit.sessionId,
      title: hit.title,
      filePath: hit.filePath,
      codexHome: hit.codexHome
    }))
  ).toEqual([
    {
      sessionId: EXTRA_SESSION_ID,
      title: 'OrcaSessionHistorySearch extra',
      filePath: archivedExtra,
      codexHome: extraHome
    },
    {
      sessionId: CODEX_SESSION_ID,
      title: 'Archived Codex Title',
      filePath: archivedDefault,
      codexHome: null
    }
  ])
})

it('prefers live sessions over archived duplicates and follows a rollout when archived', async () => {
  const defaultHome = join(harness.root, 'codex-home')
  const livePath = join(defaultHome, 'sessions', '2026', '05', '01', CODEX_ROLLOUT_FILE)
  const archivedPath = join(defaultHome, 'archived_sessions', CODEX_ROLLOUT_FILE)
  await writeCodexRollout(livePath, CODEX_SESSION_ID, 'OrcaSessionHistorySearch lifecycle')
  await writeCodexRollout(archivedPath, CODEX_SESSION_ID, 'OrcaSessionHistorySearch lifecycle')

  const roots = {
    ...harness.roots,
    codexSessionsDir: join(defaultHome, 'sessions'),
    defaultCodexHomeDir: defaultHome
  }

  await runSessionSearchPass({
    store,
    roots,
    full: true,
    recentPerAgent: Number.POSITIVE_INFINITY,
    listings: new SessionSearchDirectoryListings()
  })
  expect(
    engine.search({ query: 'OrcaSessionHistorySearch' }).hits.map((hit) => hit.filePath)
  ).toEqual([livePath])

  await rename(livePath, archivedPath)
  await runSessionSearchPass({
    store,
    roots,
    full: true,
    recentPerAgent: Number.POSITIVE_INFINITY,
    listings: new SessionSearchDirectoryListings()
  })
  expect(
    engine.search({ query: 'OrcaSessionHistorySearch' }).hits.map((hit) => hit.filePath)
  ).toEqual([archivedPath])
})

it('prefers a live rollout in an additional Codex home over an archived copy in the default home', async () => {
  const defaultHome = join(harness.root, 'codex-default-archived')
  const extraHome = join(harness.root, 'codex-extra-live')
  const archivedDefault = join(defaultHome, 'archived_sessions', CODEX_ROLLOUT_FILE)
  const liveExtra = join(extraHome, 'sessions', '2026', '05', '01', CODEX_ROLLOUT_FILE)
  const legacyArchivedDefault = join(defaultHome, 'archived_sessions', 'rollout-legacy.jsonl')
  const legacyLiveExtra = join(extraHome, 'sessions', '2026', '05', '02', 'rollout-legacy.jsonl')
  await writeCodexRollout(archivedDefault, CODEX_SESSION_ID, 'ArchivedCopyOnlyKeyword')
  await writeCodexRollout(liveExtra, CODEX_SESSION_ID, 'LiveExtraHomeUniqueKeyword')
  await writeCodexRollout(legacyArchivedDefault, EXTRA_SESSION_ID, 'LegacyArchivedCopyOnlyKeyword')
  await writeCodexRollout(legacyLiveExtra, EXTRA_SESSION_ID, 'LegacyLiveExtraUniqueKeyword')

  const roots = {
    ...harness.roots,
    codexSessionsDir: join(defaultHome, 'sessions'),
    defaultCodexHomeDir: defaultHome,
    additionalCodexSessionsDirs: [join(extraHome, 'sessions')]
  }

  await runSessionSearchPass({
    store,
    roots,
    full: true,
    recentPerAgent: Number.POSITIVE_INFINITY,
    listings: new SessionSearchDirectoryListings()
  })

  expect(
    engine.search({ query: 'LiveExtraHomeUniqueKeyword' }).hits.map((hit) => ({
      sessionId: hit.sessionId,
      filePath: hit.filePath,
      codexHome: hit.codexHome
    }))
  ).toEqual([
    {
      sessionId: CODEX_SESSION_ID,
      filePath: liveExtra,
      codexHome: extraHome
    }
  ])

  expect(
    engine.search({ query: 'LegacyLiveExtraUniqueKeyword' }).hits.map((hit) => ({
      sessionId: hit.sessionId,
      filePath: hit.filePath,
      codexHome: hit.codexHome
    }))
  ).toEqual([
    {
      sessionId: EXTRA_SESSION_ID,
      filePath: legacyLiveExtra,
      codexHome: extraHome
    }
  ])
})
