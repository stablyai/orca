import { link, mkdir, stat, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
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

let harness: SessionSearchIndexerHarness
let store: SessionSearchStore

beforeEach(async () => {
  harness = await openSessionSearchIndexerHarness('ss-codex-root-copies')
  store = new SessionSearchStore(harness.databasePath)
  registerSessionSearchIndexConsumer(store)
})

afterEach(async () => {
  resetTranscriptConsumersForTests()
  store.close()
  await harness.cleanup()
})

function homes(): { systemHome: string; systemSessions: string; runtimeSessions: string } {
  const systemHome = join(harness.root, 'home', '.codex')
  return {
    systemHome,
    systemSessions: join(systemHome, 'sessions'),
    runtimeSessions: join(harness.root, 'orca', 'codex-runtime-home', 'home', 'sessions')
  }
}

// A sweep lists every root; a recent cycle lists only each root's newest rollout here.
function pass(full: boolean): Promise<unknown> {
  const { systemHome, systemSessions, runtimeSessions } = homes()
  return runSessionSearchPass({
    store,
    roots: {
      ...harness.roots,
      defaultCodexHomeDir: systemHome,
      codexSessionsDir: systemSessions,
      additionalCodexSessionsDirs: [runtimeSessions]
    },
    full,
    recentPerAgent: 1,
    listings: new SessionSearchDirectoryListings()
  })
}

function indexed(): { files: { path: string; session: number }[]; sessionSequence: number } {
  return harness.read((db) => ({
    files: db
      .prepare('SELECT path, session_row_id AS session FROM files ORDER BY path')
      .all()
      .map((row) => ({ path: String(row.path), session: Number(row.session) })),
    sessionSequence: Number(
      db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'sessions'").get()?.seq
    )
  }))
}

const ROLLOUT = join('2026', '05', '01', CODEX_ROLLOUT_FILE)
const BODY = `${codexRolloutLines(['ls'], 'listing', 'what is here').join('\n')}\n`

async function writeAt(path: string, data: string | Buffer, mtime: Date): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, data)
  await utimes(path, mtime, mtime)
}

async function writeRuntimeRollout(): Promise<string> {
  const path = join(homes().runtimeSessions, ROLLOUT)
  await writeAt(path, BODY, new Date('2026-05-01T10:05:00Z'))
  return path
}

/** A newer system-home session pushes the copy out of that root's recent window. */
async function writeNewerSystemSession(): Promise<void> {
  const id = '019f0000-9999-7222-8333-444444444444'
  const lines = codexRolloutLines(['pwd'], '/repo', 'where am i').map((line) =>
    line.replace(CODEX_SESSION_ID, id)
  )
  await writeAt(
    join(homes().systemSessions, '2026', '05', '02', `rollout-2026-05-02T10-00-00-${id}.jsonl`),
    `${lines.join('\n')}\n`,
    new Date('2026-05-02T10:05:00Z')
  )
}

async function expectSettled(): Promise<void> {
  await writeNewerSystemSession()
  await pass(true)
  const settled = indexed()
  for (let sweep = 0; sweep < 2; sweep++) {
    await pass(false)
    await pass(true)
  }
  expect(indexed()).toEqual(settled)
  expect(settled.files.some((row) => row.path.startsWith(homes().runtimeSessions))).toBe(false)
}

it('keeps one row when the system home holds an archived copy of a runtime-home rollout', async () => {
  const runtime = await writeRuntimeRollout()
  const { mtime } = await stat(runtime)
  await writeAt(
    join(homes().systemSessions, `${ROLLOUT}.zst`),
    zstdCompressSync(Buffer.from(BODY)),
    mtime
  )
  await expectSettled()
})

it('keeps one row when the system home hardlinks a runtime-home rollout', async () => {
  const runtime = await writeRuntimeRollout()
  const linked = join(homes().systemSessions, ROLLOUT)
  await mkdir(dirname(linked), { recursive: true })
  await link(runtime, linked)
  await expectSettled()
})
