import { appendFile, link, mkdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchEngine } from '../query/session-search-engine'
import { SessionSearchStore } from '../storage/session-search-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import {
  claudeLines,
  openSessionSearchIndexerHarness,
  writeClaudeTranscript,
  type SessionSearchIndexerHarness
} from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'

let harness: SessionSearchIndexerHarness
let store: SessionSearchStore

beforeEach(async () => {
  harness = await openSessionSearchIndexerHarness('ss-root-aliases')
  await mkdir(dirname(harness.databasePath), { recursive: true })
  store = new SessionSearchStore(harness.databasePath)
  registerSessionSearchIndexConsumer(store)
})

afterEach(async () => {
  resetTranscriptConsumersForTests()
  store.close()
  await harness.cleanup()
})

function pass(claudeProfileProjectsDirs: string[], claudeProjectsDir: string): Promise<unknown> {
  return runSessionSearchPass({
    store,
    roots: { ...harness.roots, claudeProjectsDir, claudeProfileProjectsDirs },
    full: true,
    recentPerAgent: Number.POSITIVE_INFINITY,
    listings: new SessionSearchDirectoryListings()
  })
}

it('retires rows indexed under a profile root that now aliases the shared Claude projects folder', async () => {
  const transcript = join(harness.claudeProjectDir, 'shared.jsonl')
  await writeClaudeTranscript(transcript, ['hello there'], 'shared')
  const sharedProjectsDir = harness.roots.claudeProjectsDir
  if (!sharedProjectsDir) {
    throw new Error('the search harness declares no Claude projects folder')
  }
  const alias = join(harness.root, 'profile', 'projects')
  await mkdir(dirname(alias), { recursive: true })
  await symlink(sharedProjectsDir, alias, process.platform === 'win32' ? 'junction' : 'dir')

  // Older builds walked the alias as its own root and indexed its spelling of each transcript.
  await pass([alias], join(harness.root, 'unset-projects'))
  expect(store.files().map((row) => row.path)).toEqual([join(alias, 'project', 'shared.jsonl')])

  await pass([alias], sharedProjectsDir)
  expect(store.files().map((row) => row.path)).toEqual([transcript])
})

it('indexes a changed Codex fallback in the same sweep that its preferred copy disappears', async () => {
  const systemHome = join(harness.root, '.codex')
  const systemRoot = join(systemHome, 'sessions')
  const managedRoot = join(harness.root, 'codex-runtime-home', 'home', 'sessions')
  const sessionId = 'a0000000-1111-2222-3333-444444444444'
  const file = `rollout-2026-12-12T12-34-56-${sessionId}.jsonl`
  const preferred = join(systemRoot, '2026', '12', '12', file)
  const backup = join(managedRoot, '2026', '12', '12', file)
  const timestamp = '2026-12-12T12:34:56.000Z'
  const message = (text: string) =>
    JSON.stringify({
      timestamp,
      type: 'event_msg',
      payload: { type: 'user_message', message: text }
    })
  const sweep = (codexSessionsDir: string, additionalCodexSessionsDirs: string[] = []) =>
    runSessionSearchPass({
      store,
      roots: {
        ...harness.roots,
        defaultCodexHomeDir: systemHome,
        codexSessionsDir,
        additionalCodexSessionsDirs
      },
      full: true,
      recentPerAgent: Number.POSITIVE_INFINITY,
      listings: new SessionSearchDirectoryListings()
    })

  await mkdir(dirname(preferred), { recursive: true })
  await mkdir(dirname(backup), { recursive: true })
  const meta = JSON.stringify({
    timestamp,
    type: 'session_meta',
    payload: { id: sessionId, cwd: harness.root, timestamp, source: 'cli' }
  })
  await writeFile(backup, `${meta}\n${message('firsttranscriptword')}\n`)
  await sweep(managedRoot)
  await link(backup, preferred)
  await sweep(systemRoot, [managedRoot])
  await sweep(systemRoot, [managedRoot])
  expect(store.files().map((row) => row.path)).toEqual([preferred])

  await appendFile(backup, `${message('newtranscriptword')}\n`)
  await unlink(preferred)
  await sweep(systemRoot, [managedRoot])

  const search = new SessionSearchEngine(store.rawConnection)
  for (const query of ['firsttranscriptword', 'newtranscriptword']) {
    expect(search.search({ query, limit: 10 }).hits.map((hit) => hit.filePath)).toEqual([backup])
  }
})

it('indexes a grown Claude transcript in the first sweep after its search row was removed', async () => {
  const sharedProjectsDir = harness.roots.claudeProjectsDir
  if (!sharedProjectsDir) {
    throw new Error('the search harness declares no Claude projects folder')
  }
  const transcript = join(harness.claudeProjectDir, 'grown.jsonl')
  await writeClaudeTranscript(transcript, ['firsttranscriptword'], 'grown')
  await pass([], sharedProjectsDir)
  expect(store.files().map((row) => row.path)).toEqual([transcript])

  // The parser keeps its resume point after the row goes, as when an alias row is retired.
  store.removeFile(transcript)
  await appendFile(transcript, `${claudeLines(['newtranscriptword'], 'grown', 2).join('\n')}\n`)
  await pass([], sharedProjectsDir)

  const search = new SessionSearchEngine(store.rawConnection)
  for (const query of ['firsttranscriptword', 'newtranscriptword']) {
    expect(search.search({ query, limit: 10 }).hits.map((hit) => hit.filePath)).toEqual([
      transcript
    ])
  }
})
