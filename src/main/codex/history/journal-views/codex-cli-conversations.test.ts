import { build } from 'esbuild'
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../../../sqlite/sync-database'
import type * as ForeignSqliteEntryPath from '../../../foreign-sqlite-readers/foreign-sqlite-reader-entry-path'
import { CODEX_CLI_CONVERSATIONS } from './codex-cli-conversations'

const { worker } = vi.hoisted(() => ({ worker: { path: '' } }))

vi.mock(
  '../../../foreign-sqlite-readers/foreign-sqlite-reader-entry-path',
  async (importOriginal) => ({
    ...(await importOriginal<typeof ForeignSqliteEntryPath>()),
    resolveForeignSqliteReaderEntryPath: () => worker.path
  })
)

let workerDir: string

beforeAll(async () => {
  workerDir = await mkdtemp(join(tmpdir(), 'orca-codex-index-worker-test-'))
  worker.path = join(workerDir, 'foreign-sqlite-reader-entry.cjs')
  await build({
    entryPoints: ['src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts'],
    outfile: worker.path,
    bundle: true,
    platform: 'node',
    format: 'cjs'
  })
})

afterAll(() => rm(workerDir, { recursive: true, force: true }))

const thread = '01a1873b-dd61-7641-926c-60dddd810887'
const plain = `rollout-2026-10-29T16-06-51-${thread}.jsonl`

describe('finding a Codex rollout to import', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'codex-import-'))
    // Other homes are searched for a newer plain copy, so none may be this machine's.
    vi.stubEnv('HOME', join(root, 'user'))
    vi.stubEnv('USERPROFILE', join(root, 'user'))
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  async function rollout(home: string, name: string, modified = 1_000): Promise<string> {
    const path = join(home, 'sessions', '2026', '10', '29', name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '{}\n')
    await utimes(path, modified, modified)
    return path
  }

  const found = (home: string) =>
    CODEX_CLI_CONVERSATIONS.transcriptImport!.findTranscript({
      providerSessionId: thread,
      store: join(home, 'sessions'),
      launchEnv: {},
      workspaceCwd: root,
      strictErrors: true
    })

  it('finds a rollout Codex compressed, and the plain one once Codex decompresses it', async () => {
    const home = join(root, 'home')
    const compressed = await rollout(home, `${plain}.zst`)
    expect(await found(home)).toBe(compressed)
    // Codex appends to the plain form and reads it first while both exist.
    const current = await rollout(home, plain)
    expect(await found(home)).toBe(current)
  })

  it('skips a compressed copy another home has since added turns to', async () => {
    const left = join(root, 'left')
    const moved = join(root, 'user', '.codex')
    const compressed = await rollout(left, `${plain}.zst`, 2_000)
    await rollout(moved, plain, 1_000)
    expect(await found(left)).toBe(compressed)
    const current = await rollout(moved, plain, 3_000)
    expect(await found(left)).toBeNull()
    expect(await found(moved)).toBe(current)
  })

  it('ignores compressed copies in the legacy shared home', async () => {
    const legacy = join(root, 'user-data', 'codex-runtime-home', 'home')
    await rollout(legacy, `${plain}.zst`)
    expect(await found(legacy)).toBeNull()
  })

  it('imports the indexed continuation and accepts only its verified same-account representations', async () => {
    const home = join(root, 'home')
    const old = await rollout(home, plain)
    const leafName = plain.replace('.jsonl', '_01a1873b-dd61-7641-926c-60dddd810888.jsonl')
    const compressed = await rollout(home, `${leafName}.zst`)
    const leaf = compressed.slice(0, -'.zst'.length)
    const meta = (id: string) =>
      `${JSON.stringify({ type: 'session_meta', payload: { id, base_instructions: 'x'.repeat(70_000) } })}\n`
    await writeFile(compressed, zstdCompressSync(meta(thread)))

    const sharedIndex = join(home, 'sqlite')
    await mkdir(sharedIndex)
    const config = join(home, 'config.toml')
    await writeFile(config, 'sqlite_home = "sqlite"\n')
    const dbPath = join(sharedIndex, 'state_5.sqlite')
    const db = new SyncDatabase(dbPath)
    const workspaceCwd = join(root, 'workspace')
    await mkdir(workspaceCwd)
    const launchEnv = { CODEX_SQLITE_HOME: '../missing' }
    const fromHistory = () =>
      CODEX_CLI_CONVERSATIONS.transcriptImport!.findHistoryTranscript!({
        providerSessionId: thread,
        store: join(home, 'sessions'),
        launchEnv,
        workspaceCwd,
        strictErrors: true
      })
    try {
      db.pragma('journal_mode = WAL')
      db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)')
      db.prepare('INSERT INTO threads VALUES (?, ?)').run(thread, leaf)
      const externalFiles = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]
      const before = await Promise.all(externalFiles.map((path) => readFile(path)))
      expect(await fromHistory()).toBe(await realpath(compressed))
      expect(await Promise.all(externalFiles.map((path) => readFile(path)))).toEqual(before)
      expect(await found(home)).toBe(old)

      await rm(config)
      launchEnv.CODEX_SQLITE_HOME = '../home/sqlite'
      expect(await fromHistory()).toBe(await realpath(compressed))

      const moved = join(root, 'user', '.codex')
      await utimes(compressed, 2_000, 2_000)
      await rollout(moved, plain, 3_000)
      expect(await fromHistory()).toBe(await realpath(compressed))
      const newerTwin = await rollout(moved, leafName, 3_000)
      expect(await fromHistory()).toBeNull()
      await rm(newerTwin)

      await writeFile(leaf, meta(thread))
      db.prepare('UPDATE threads SET rollout_path = ?').run(compressed)
      expect(await fromHistory()).toBe(await realpath(leaf))

      const foreign = await rollout(join(root, 'other-account'), leafName)
      await writeFile(foreign, meta(thread))
      db.prepare('UPDATE threads SET rollout_path = ?').run(foreign)
      expect(await fromHistory()).toBe(old)

      await writeFile(leaf, meta('other-thread'))
      db.prepare('UPDATE threads SET rollout_path = ?').run(leaf)
      expect(await fromHistory()).toBe(old)
    } finally {
      db.close()
    }
  })
})
