import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as foreignReads from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { readCodexGoneRunRollout } from '../../../foreign-sqlite-readers/readers/codex-gone-run-rollout'
import { writeCodexHistoryFixture } from '../../../native-chat/agent-session-journal/history-import/codex-history-test-fixture'
import { prepareLegacyTranscriptImport } from '../../../native-chat/agent-session-journal/history-import/journal-legacy-import'
import SyncDatabase from '../../../sqlite/sync-database'
import { resolveCodexAdoptionRollout } from './codex-adoption-rollout'

const thread = '01a17c7f-6f58-7a73-b87a-a8702ff2da17'
const continuation = '01a17c81-30d1-72f0-b84e-002ddfe6fd47'
const other = '01a17c80-30d1-72f0-b84e-002ddfe6fd47'
let home: string
let store: string
let folder: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-indexed-rollout-'))
  store = join(home, 'sessions')
  folder = join(store, '2026', '10', '27')
  await mkdir(folder, { recursive: true })
  vi.spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker').mockImplementation(
    (codexHomePath, sqliteHomeEnv, threadId) =>
      readCodexGoneRunRollout({ codexHomePath, sqliteHomeEnv, threadId })
  )
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(home, { recursive: true, force: true })
})

function index(path: string) {
  const db = new SyncDatabase(join(home, 'state_5.sqlite'))
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)')
    db.prepare('INSERT INTO threads VALUES (?, ?)').run(thread, path)
  } finally {
    db.close()
  }
}

async function compress(path: string) {
  await writeFile(`${path}.zst`, zstdCompressSync(await readFile(path)))
  await rm(path)
  return `${path}.zst`
}

it.each(['plain', 'compressed'])(
  'imports the indexed %s continuation of a compressed original',
  async (form) => {
    const original = await writeCodexHistoryFixture(folder, thread, ['first'])
    const stale = await compress(original.filePath)
    const head = await writeCodexHistoryFixture(
      folder,
      continuation,
      ['latest'],
      original.position,
      thread
    )
    await writeCodexHistoryFixture(folder, other, ['unrelated'], original.position, thread)
    index(head.filePath)
    if (form === 'compressed') {
      await compress(head.filePath)
    }
    const filePath = await resolveCodexAdoptionRollout(store, thread, stale, null)
    const result = await prepareLegacyTranscriptImport({
      agent: 'codex',
      sessionId: thread,
      options: {
        filePath,
        source: { providerSessionId: thread, conversationStore: store, workspaceCwd: home }
      }
    })
    expect(result.ok && result.items.map((item) => item.body)).toMatchObject([
      { blocks: [{ text: 'first' }] },
      { blocks: [{ text: 'first answer' }] },
      { blocks: [{ text: 'latest' }] },
      { blocks: [{ text: 'latest answer' }] }
    ])
  }
)

it('only adopts a standalone indexed replacement while its identity matches', async () => {
  const original = await writeCodexHistoryFixture(folder, thread, ['original'])
  const head = await writeCodexHistoryFixture(
    folder,
    continuation,
    ['replacement'],
    undefined,
    thread
  )
  const resolve = () => resolveCodexAdoptionRollout(store, thread, original.filePath, null)
  expect(await resolve()).toBe(original.filePath)
  index(head.filePath)
  expect(await resolve()).toBe(await realpath(head.filePath))
  await writeFile(head.filePath, JSON.stringify({ type: 'session_meta', payload: { id: other } }))
  expect(await resolve()).toBe(original.filePath)
  await rm(head.filePath)
  expect(await resolve()).toBe(original.filePath)
})
