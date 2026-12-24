import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { writeAntigravityTranscript } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { registerSessionSearchIndexConsumer } from '../indexing/session-search-index-consumer'
import {
  openSessionSearchIndexerHarness,
  type SessionSearchIndexerHarness
} from '../indexing/session-search-indexer-test-fixture'
import { runSessionSearchPass } from '../indexing/session-search-pass'
import { SessionSearchEngine } from '../query/session-search-engine'
import { SessionSearchStore } from './session-search-store'

const PARENT_ID = '5c1d7e90-2b4a-4f63-9a8e-7d6c5b4a3f21'
const SUBAGENT_ID = '9a4f8b21-3c6d-4e7a-8b10-1f2e3d4c5b6a'

let harness: SessionSearchIndexerHarness
let store: SessionSearchStore
let home: string
let brain: string
let subagentPath: string

beforeEach(async () => {
  harness = await openSessionSearchIndexerHarness('orca-antigravity-subagent-repair')
  home = join(harness.root, 'provider-home')
  brain = join(home, '.gemini', 'antigravity-cli', 'brain')
  await writeAntigravityTranscript(brain, PARENT_ID, [
    {
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-12-01T10:00:00.000Z',
      content: '<USER_REQUEST>aardvark login timeout</USER_REQUEST>'
    }
  ])
  subagentPath = await writeAntigravityTranscript(brain, SUBAGENT_ID, [
    {
      source: 'SYSTEM',
      type: 'SYSTEM_MESSAGE',
      created_at: '2026-12-01T10:01:00.000Z',
      content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] sender=${PARENT_ID} priority=MESSAGE_PRIORITY_HIGH content=Find the login code.\n</SYSTEM_MESSAGE>`
    },
    {
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-01T10:01:05.000Z',
      content: 'aardvark handler located'
    }
  ])
  openStore()
  await pass()
})

afterEach(async () => {
  resetTranscriptConsumersForTests()
  store.close()
  await harness.cleanup()
})

function openStore(): void {
  store = new SessionSearchStore(harness.databasePath)
  registerSessionSearchIndexConsumer(store)
}

function restartStore(): void {
  resetTranscriptConsumersForTests()
  store.close()
  openStore()
}

function pass(): Promise<unknown> {
  return runSessionSearchPass({
    store,
    roots: { ...harness.roots, antigravityAppHome: home, antigravityBrainDir: brain },
    full: true,
    recentPerAgent: Number.POSITIVE_INFINITY,
    listings: new SessionSearchDirectoryListings()
  })
}

function searchHits(query: string): string[] {
  return harness
    .write((db) => new SessionSearchEngine(db).search({ query }).hits.map((hit) => hit.sessionId))
    .sort()
}

function filesAwaitingReread(): unknown[] {
  return harness.read((db) => db.prepare('SELECT path FROM files WHERE byte_offset = -1').all())
}

it('drops a subagent an older build indexed, rereading only that transcript and only once', async () => {
  expect(searchHits('aardvark')).toEqual([PARENT_ID])
  harness.write((db) => {
    const session = db
      .prepare(
        `INSERT INTO sessions(agent, session_id, file_path, title, message_count, resume_command)
         VALUES ('antigravity', ?, ?, 'Locate login code', 1, '')`
      )
      .run(SUBAGENT_ID, subagentPath).lastInsertRowid
    const message = db
      .prepare("INSERT INTO messages(session_row_id, role) VALUES (?, 'assistant')")
      .run(session).lastInsertRowid
    db.prepare('INSERT INTO messages_fts(rowid, assistant_text) VALUES (?, ?)').run(
      message,
      'aardvark handler located'
    )
    db.prepare('UPDATE files SET session_row_id = ? WHERE path = ?').run(session, subagentPath)
    db.prepare("DELETE FROM meta WHERE key = 'antigravity_subagent_files_version'").run()
  })
  expect(searchHits('aardvark')).toEqual([PARENT_ID, SUBAGENT_ID])

  restartStore()
  expect(filesAwaitingReread()).toEqual([{ path: subagentPath }])
  await pass()
  expect(searchHits('aardvark')).toEqual([PARENT_ID])

  restartStore()
  expect(filesAwaitingReread()).toEqual([])
})

it('indexes the whole subagent transcript once the user writes to it', async () => {
  await appendFile(
    subagentPath,
    `${JSON.stringify({
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-12-01T10:02:00.000Z',
      content: '<USER_REQUEST>zebra follow-up</USER_REQUEST>'
    })}\n`
  )
  await pass()
  await pass()
  expect(searchHits('zebra')).toEqual([SUBAGENT_ID])
  expect(searchHits('aardvark')).toEqual([PARENT_ID, SUBAGENT_ID])
})
