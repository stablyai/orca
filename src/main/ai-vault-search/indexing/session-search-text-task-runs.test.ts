import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { buildConversationNamePrompt } from '../../../shared/source-control/ai/generation/conversation-name-generation'
import { buildDictationCleanupPrompt } from '../../../shared/speech/dictation/dictation-cleanup'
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

const NAMING_RUN_ID = 'name-run'
const REAL_CHAT_ID = 'real-chat'
const DICTATION_RUN_ID = 'dictation-run'
const namingPrompt = buildConversationNamePrompt({ firstPrompt: 'aardvark flaky login test' })

let harness: SessionSearchIndexerHarness
let store: SessionSearchStore

beforeEach(async () => {
  harness = await openSessionSearchIndexerHarness('ss-text-task-runs')
  openStore()
  await writeClaudeTranscript(
    join(harness.claudeProjectDir, `${NAMING_RUN_ID}.jsonl`),
    [namingPrompt],
    NAMING_RUN_ID
  )
  // A real chat that quotes the naming prompt stays searchable.
  await writeClaudeTranscript(
    join(harness.claudeProjectDir, `${REAL_CHAT_ID}.jsonl`),
    ['why do naming runs show up?', namingPrompt],
    REAL_CHAT_ID
  )
  await writeClaudeTranscript(
    join(harness.claudeProjectDir, `${DICTATION_RUN_ID}.jsonl`),
    [buildDictationCleanupPrompt({ text: 'Name this chat', voice: undefined, terms: [] })],
    DICTATION_RUN_ID
  )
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

function pass(): Promise<unknown> {
  return runSessionSearchPass({
    store,
    roots: harness.roots,
    full: true,
    recentPerAgent: Number.POSITIVE_INFINITY,
    listings: new SessionSearchDirectoryListings()
  })
}

function searchHits(query = 'Name this chat'): string[] {
  return harness
    .write((db) => new SessionSearchEngine(db).search({ query }).hits.map((hit) => hit.sessionId))
    .sort()
}

it('keeps chat-naming and dictation runs out of search like the session list does', async () => {
  await pass()
  expect(searchHits()).toEqual([REAL_CHAT_ID])
})

it('indexes the whole transcript once a hidden run grows into a conversation', async () => {
  await pass()
  await appendFile(
    join(harness.claudeProjectDir, `${NAMING_RUN_ID}.jsonl`),
    `${claudeLines(['zebra follow-up'], NAMING_RUN_ID, 2).join('\n')}\n`
  )
  await pass()
  await pass()
  expect(searchHits('zebra')).toEqual([NAMING_RUN_ID])
  expect(searchHits('aardvark')).toEqual([NAMING_RUN_ID, REAL_CHAT_ID])
})

it.each([
  ['a prompt title', namingPrompt.replace(/\s+/g, ' ').slice(0, 96)],
  ['an agent-generated title', 'Flaky login test name']
])('drops chat-naming runs an older build indexed under %s', async (_label, title) => {
  await pass()
  // An older build indexed the naming run like any chat.
  harness.write((db) => {
    const path = join(harness.claudeProjectDir, `${NAMING_RUN_ID}.jsonl`)
    const session = db
      .prepare(
        `INSERT INTO sessions(agent, session_id, file_path, title, message_count, resume_command)
         VALUES ('claude', ?, ?, ?, 2, '')`
      )
      .run(NAMING_RUN_ID, path, title).lastInsertRowid
    const message = db
      .prepare("INSERT INTO messages(session_row_id, role) VALUES (?, 'user')")
      .run(session).lastInsertRowid
    db.prepare('INSERT INTO messages_fts(rowid, user_text) VALUES (?, ?)').run(
      message,
      namingPrompt
    )
    db.prepare('UPDATE files SET session_row_id = ? WHERE path = ?').run(session, path)
    db.prepare("DELETE FROM meta WHERE key = 'text_task_files_version'").run()
  })
  expect(searchHits()).toContain(NAMING_RUN_ID)

  resetTranscriptConsumersForTests()
  store.close()
  openStore()
  await pass()
  expect(searchHits()).toEqual([REAL_CHAT_ID])
})
