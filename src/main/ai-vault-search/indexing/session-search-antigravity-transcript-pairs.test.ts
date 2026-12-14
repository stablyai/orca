import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { writeAntigravityTranscript } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { pairAntigravityTranscriptCandidates } from '../../ai-vault/scanners/antigravity/antigravity-transcript-candidates'
import { antigravitySiblingTranscriptPath } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { scanAiVaultSessions } from '../../ai-vault/session-scanner'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { discoverSessionSearchCandidates } from '../discovery/session-search-scan-roots'
import { SessionSearchEngine } from '../query/session-search-engine'
import { SessionSearchStore } from '../storage/session-search-store'
import {
  collectAdmittedAntigravityWindow,
  createAdmittedAntigravityPrefetchState
} from './session-search-antigravity-prefetch'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import {
  openSessionSearchIndexerHarness,
  type SessionSearchIndexerHarness
} from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'

let harness: SessionSearchIndexerHarness
let store: SessionSearchStore
let brain: string

beforeEach(async () => {
  harness = await openSessionSearchIndexerHarness('ss-antigravity-pairs')
  store = new SessionSearchStore(join(harness.root, 'search.sqlite'))
  registerSessionSearchIndexConsumer(store)
  brain = join(harness.root, 'provider-home', '.gemini', 'antigravity-cli', 'brain')
})

afterEach(async () => {
  resetTranscriptConsumersForTests()
  store.close()
  await harness.cleanup()
})

const roots = () => ({
  ...harness.roots,
  antigravityAppHome: join(harness.root, 'provider-home'),
  antigravityBrainDir: brain
})

function pass(): Promise<unknown> {
  return runSessionSearchPass({
    store,
    roots: roots(),
    full: true,
    recentPerAgent: Number.POSITIVE_INFINITY,
    listings: new SessionSearchDirectoryListings()
  })
}

function hits(query: string) {
  return new SessionSearchEngine(store.connection).search({
    query,
    filters: { agents: ['antigravity'] }
  }).hits
}

async function writeCompact(sessionId: string): Promise<string> {
  return writeAntigravityTranscript(brain, sessionId, [
    {
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-05-01T10:00:00.000Z',
      content: '<USER_REQUEST>pairedopening</USER_REQUEST>'
    },
    {
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-05-01T10:00:30.000Z',
      content: 'truncated',
      truncated_fields: ['content']
    }
  ])
}

async function writeFull(compactPath: string): Promise<string> {
  const fullPath = antigravitySiblingTranscriptPath(compactPath)
  if (!fullPath) {
    throw new Error('not an Antigravity transcript path')
  }
  const records = [
    {
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-05-01T10:00:00.000Z',
      content: '<USER_REQUEST>pairedopening</USER_REQUEST>'
    },
    {
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-05-01T10:00:30.000Z',
      content: 'untruncatedanswerneedle'
    }
  ]
  await writeFile(fullPath, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)
  return fullPath
}

it('indexes a conversation with compact and full transcripts as one session from the full one', async () => {
  const fullPath = await writeFull(await writeCompact('paired'))

  await pass()

  expect(store.files().map((row) => row.path)).toEqual([fullPath])
  expect(hits('pairedopening')).toMatchObject([{ sessionId: 'paired', filePath: fullPath }])
  expect(hits('untruncatedanswerneedle')).toHaveLength(1)
  const listed = await scanAiVaultSessions(roots())
  expect(listed.sessions).toMatchObject([{ sessionId: 'paired', filePath: fullPath }])
})

it('does not index the compact transcript when a scoped session scan walks the conversation', async () => {
  const fullPath = await writeFull(await writeCompact('scoped'))
  await pass()

  const scopePaths = [join(harness.root, 'some-workspace')]
  await scanAiVaultSessions({ ...roots(), scopePaths })
  await scanAiVaultSessions({ ...roots(), scopePaths, scopeOnly: true })

  expect(store.files().map((row) => row.path)).toEqual([fullPath])
  expect(hits('pairedopening')).toHaveLength(1)
})

it('retires the compact transcript row indexed before its full sibling became preferred', async () => {
  const compactPath = await writeCompact('upgraded')
  await pass()
  expect(store.files().map((row) => row.path)).toEqual([compactPath])

  const fullPath = await writeFull(compactPath)
  await pass()
  await pass()

  expect(store.files().map((row) => row.path)).toEqual([fullPath])
  expect(hits('pairedopening')).toMatchObject([{ sessionId: 'upgraded', filePath: fullPath }])

  // The retired compact alias has no row, but summary prefetch must not admit a conversation the pass skips.
  const { candidates } = await discoverSessionSearchCandidates(roots(), {
    limitPerAgent: Number.POSITIVE_INFINITY
  })
  const historyPath = candidates[0]?.antigravityHistoryPath
  expect(candidates.map((choice) => choice.alternatives?.length)).toEqual([2])
  const window = collectAdmittedAntigravityWindow(
    candidates,
    new Map(store.files().map((row) => [row.path, row])),
    store,
    createAdmittedAntigravityPrefetchState(),
    0,
    undefined,
    historyPath
  )
  expect(window.size).toBe(0)
})

it('pairs only the two monolithic transcripts of one logs dir, on POSIX and Windows paths', () => {
  const choice = (path: string, mtimeMs: number) => ({
    agent: 'antigravity' as const,
    file: { path, mtimeMs, modifiedAt: '', sizeBytes: 1 },
    codexHome: null
  })
  const win = 'C:\\Users\\ada\\.gemini\\antigravity\\brain\\w\\.system_generated\\logs'
  const ide = '/home/ada/.gemini/antigravity/brain/same/.system_generated/logs'
  const cli = '/home/ada/.gemini/antigravity-cli/brain/same/.system_generated/logs'
  const paired = pairAntigravityTranscriptCandidates([
    choice(`${win}\\transcript.jsonl`, 9),
    choice(`${ide}/transcript.jsonl`, 8),
    choice(`${win}\\transcript_full.jsonl`, 7),
    choice(`${cli}/transcript.jsonl`, 6),
    choice(`${cli}/chunks/transcript_full/00000000.jsonl`, 5)
  ])
  expect(
    paired.map((entry) => [entry.file.path, entry.alternatives?.map((alt) => alt.file.path)])
  ).toEqual([
    [
      `${win}\\transcript_full.jsonl`,
      [`${win}\\transcript_full.jsonl`, `${win}\\transcript.jsonl`]
    ],
    [`${ide}/transcript.jsonl`, undefined],
    [`${cli}/transcript.jsonl`, undefined],
    [`${cli}/chunks/transcript_full/00000000.jsonl`, undefined]
  ])
})
