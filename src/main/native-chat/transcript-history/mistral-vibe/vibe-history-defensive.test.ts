import {
  appendFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionSearchReadDecision } from '../../../ai-vault-search/indexing/session-search-read-decision'
import { observeSessionFile } from '../../../ai-vault/discovery/session-file-observation'
import { isolatedScanRoots } from '../../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../../ai-vault/session-scanner'
import { fileVersionStamp } from '../../../ai-vault/session-scanner-types'
import * as transcriptFs from '../../transcript-filesystem/wsl-transcript-fs-access'
import * as accounts from '../../../managed-data-accounts/service'
import type * as metadataFile from './vibe-metadata-file'
import { resolveVibeHistoryStores, vibeLegacyPrefixesByRoot } from './vibe-history-stores'
import { readVibeLegacyRecords } from './vibe-legacy-session'
import { readVibeSessionLogging } from './vibe-session-paths'
import { readVibeStoreJson } from './vibe-store-json'

const configRead = vi.hoisted(() => ({ held: Promise.resolve() }))

vi.mock('./vibe-metadata-file', async (original) => {
  const actual = await original<typeof metadataFile>()
  return {
    ...actual,
    vibeMetadataFile: async (...args: Parameters<typeof actual.vibeMetadataFile>) => {
      await configRead.held
      return actual.vibeMetadataFile(...args)
    }
  }
})

vi.mock('../../transcript-filesystem/wsl-transcript-fs-access', async (original) => {
  const actual = await original<typeof transcriptFs>()
  return { ...actual, wslGatedReaddir: vi.fn(actual.wslGatedReaddir) }
})

const LEGACY_ID = '11111111-aaaa-4aaa-8aaa-000000000001'
const UNIFIED_ID = 'a4e3289a-785a-4488-b238-f404d687c1b6'

let root: string
let home: string

async function writeLegacy(saveDir: string, folder: string, sessionId: string, log: string) {
  const directory = join(saveDir, folder)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, 'meta.json'),
    JSON.stringify({
      session_id: sessionId,
      start_time: '2025-03-04T10:00:00.000000+00:00',
      end_time: '2025-03-04T10:05:00.000000+00:00',
      environment: { working_directory: root },
      total_messages: 1
    })
  )
  await writeFile(join(directory, 'messages.jsonl'), log)
  return directory
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-vibe-history-defensive-'))
  home = join(root, 'home')
  await mkdir(home)
  vi.stubEnv('VIBE_HOME', home)
  vi.spyOn(accounts, 'getManagedDataAccountService').mockReturnValue(
    new accounts.ManagedDataAccountService(join(root, 'managed-data-accounts'))
  )
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('finds both Vibe stores in a workspace-wide save_dir without listing its other folders', async () => {
  const workspace = join(root, 'workspace')
  const config = '[session_logging]\nsave_dir = "."\nsession_prefix = "vibe"'
  if (process.platform === 'win32') {
    await writeFile(join(home, 'config.toml'), config)
  } else {
    // Dotfile managers link config.toml, and Vibe follows the link.
    await writeFile(join(root, 'vibe.toml'), config)
    await symlink(join(root, 'vibe.toml'), join(home, 'config.toml'))
  }
  const legacy = await writeLegacy(
    workspace,
    'vibe_20250304_100000_11111111',
    LEGACY_ID,
    JSON.stringify({ role: 'user', content: 'Earlier format', injected: false })
  )
  const otherPrefix = await writeLegacy(
    workspace,
    'session_20250304_100000_22222222',
    '22222222-bbbb-4bbb-8bbb-000000000002',
    JSON.stringify({ role: 'user', content: 'Not this store', injected: false })
  )
  const unrelated = [join(workspace, 'src'), join(workspace, 'node_modules'), otherPrefix]
  await mkdir(join(workspace, 'src', 'nested'), { recursive: true })
  await mkdir(join(workspace, 'node_modules', 'pkg'), { recursive: true })
  const unified = join(workspace, 'unified', UNIFIED_ID)
  await mkdir(join(unified, 'generations', '0000000000000001'), { recursive: true })
  await writeFile(
    join(unified, 'CURRENT'),
    JSON.stringify({
      store_format: 'mistral.vibe.unified-session-store/v1',
      session_id: UNIFIED_ID,
      generation: '0000000000000001'
    })
  )
  await writeFile(
    join(unified, 'generations', '0000000000000001', 'projection-state.json'),
    JSON.stringify({
      session_id: UNIFIED_ID,
      snapshot: { session: { id: UNIFIED_ID } },
      session_api: { agent_config: { workdir: root }, turn_outcomes: { first: true } }
    })
  )

  const stores = await resolveVibeHistoryStores([workspace])
  expect(stores).toEqual([
    { home, rootDir: join(home, 'unified'), legacyRootDir: home, prefix: 'vibe' },
    { home, rootDir: join(workspace, 'unified'), legacyRootDir: workspace, prefix: 'vibe' }
  ])
  const readdir = vi.mocked(transcriptFs.wslGatedReaddir).mockClear()
  const result = await scanAiVaultSessions({
    ...isolatedScanRoots(root),
    wslHomeDirs: [],
    mistralVibeSessionDirs: stores.map((store) => store.rootDir),
    mistralVibeLegacyPrefixes: { [workspace]: ['vibe'] }
  })

  expect(
    result.sessions
      .filter((row) => row.agent === 'mistral-vibe')
      .map((row) => row.filePath)
      .sort()
  ).toEqual([join(legacy, 'meta.json'), join(unified, 'CURRENT')].sort())
  const listed = readdir.mock.calls.map(([path]) => path)
  expect(listed).toEqual(expect.arrayContaining([workspace, legacy, join(workspace, 'unified')]))
  expect(listed.filter((path) => unrelated.some((dir) => path.startsWith(dir)))).toEqual([])
})

it('lists every configured prefix of a save_dir that is reached through two spellings', async () => {
  const store = join(root, 'store')
  const alias = join(root, 'alias')
  const log = JSON.stringify({ role: 'user', content: 'Earlier format', injected: false })
  const current = await writeLegacy(store, 'session_20250304_100000_11111111', LEGACY_ID, log)
  const archived = await writeLegacy(
    store,
    'archived_20261201_120000_abcd1234',
    'abcd1234-bbbb-4bbb-8bbb-000000000002',
    log
  )
  await symlink(store, alias, 'junction')

  const prefixes = await vibeLegacyPrefixesByRoot([
    { legacyRootDir: store, prefix: 'session' },
    { legacyRootDir: alias, prefix: 'archived' }
  ])
  expect(prefixes).toEqual({ [store]: ['session', 'archived'], [alias]: ['session', 'archived'] })
  const result = await scanAiVaultSessions({
    ...isolatedScanRoots(root),
    wslHomeDirs: [],
    mistralVibeSessionDirs: [join(store, 'unified'), join(alias, 'unified')],
    mistralVibeLegacyPrefixes: prefixes
  })

  expect(
    result.sessions
      .filter((row) => row.agent === 'mistral-vibe')
      .map((row) => row.filePath)
      .sort()
  ).toEqual([join(archived, 'meta.json'), join(current, 'meta.json')])
})

it('lets a cancelled store lookup stop waiting on a config read another lookup still needs', async () => {
  const custom = join(root, 'custom-store')
  await writeFile(
    join(home, 'config.toml'),
    `[session_logging]\nsave_dir = ${JSON.stringify(custom)}`
  )
  let release = (): void => {}
  configRead.held = new Promise((resolve) => {
    release = resolve
  })
  const cancelled = new AbortController()
  const reason = new Error('scan cancelled')

  const stopped = resolveVibeHistoryStores(undefined, cancelled.signal)
  const independent = resolveVibeHistoryStores()
  cancelled.abort(reason)
  // The file read is still held: the cancelled lookup returns without it.
  await expect(stopped).rejects.toBe(reason)
  release()

  expect((await independent).map((store) => store.legacyRootDir)).toEqual([custom])
})

it('ignores a config.toml over the read bound', async () => {
  await writeFile(
    join(home, 'config.toml'),
    `[session_logging]\nsave_dir = ${JSON.stringify(join(root, 'elsewhere'))}\n#${'x'.repeat(1024 * 1024)}`
  )

  expect((await readVibeSessionLogging(home)).saveDir(home)).toBe(join(home, 'logs', 'session'))
})

it('reads a large earlier-format log whole and refuses one that is hard-linked', async () => {
  const records = 60_000
  const log = Array.from({ length: records }, (_, index) =>
    JSON.stringify({ role: 'user', content: `é${index} ${'ü'.repeat(40)}`, injected: false })
  ).join('\n')
  const directory = await writeLegacy(
    join(home, 'logs', 'session'),
    'session_20250304_100000_11111111',
    LEGACY_ID,
    log
  )
  expect(Buffer.byteLength(log)).toBeGreaterThan(6 * 1024 * 1024)

  let count = 0
  let last: unknown
  for await (const record of readVibeLegacyRecords(directory)) {
    count += 1
    last = record.content
  }
  expect([count, last]).toEqual([records, `é59999 ${'ü'.repeat(40)}`])

  const linked = join(home, 'logs', 'session', 'session_20250304_100000_33333333')
  await mkdir(linked)
  await writeFile(join(root, 'outside.jsonl'), '{"role":"user","content":"Outside the store"}')
  await link(join(root, 'outside.jsonl'), join(linked, 'messages.jsonl'))
  await expect(readVibeLegacyRecords(linked).next()).rejects.toThrow('Invalid Vibe session file')
})

it('refuses store metadata that has a second link', async () => {
  await writeFile(join(root, 'outside.json'), '{"session_id":"outside"}')
  await link(join(root, 'outside.json'), join(home, 'CURRENT'))
  await expect(readVibeStoreJson(join(home, 'CURRENT'), 1024)).rejects.toThrow(
    'Invalid Vibe session file'
  )
})

it('rereads a session for search when its log grows under a later-dated CURRENT', async () => {
  const current = join(home, 'CURRENT')
  const log = join(home, 'journal.log')
  await writeFile(current, '{}')
  await writeFile(log, 'first\n')
  const ahead = new Date('2100-01-01T00:00:00Z')
  await utimes(current, ahead, ahead)
  const observe = async (revision: boolean) => {
    const seen = await observeSessionFile(current, undefined, undefined, async () =>
      revision
        ? { path: home, revision: await readFile(log, 'utf8'), mtimeMs: 1, sizeBytes: 1 }
        : undefined
    )
    if (!('file' in seen)) {
      throw new Error(seen.issue.message)
    }
    return { ...seen.file, modifiedAt: '' }
  }
  const indexed = await observe(true)
  const stamp = fileVersionStamp(indexed) ?? null
  await appendFile(log, 'second\n')
  const decide = (file: Awaited<ReturnType<typeof observe>>, held = false) =>
    sessionSearchReadDecision({
      candidate: { agent: 'mistral-vibe', file, codexHome: null },
      row: {
        path: current,
        identity: null,
        mtimeMs: indexed.mtimeMs,
        sizeBytes: stamp,
        state: held ? 'failed' : 'current',
        failCount: held ? 3 : 0,
        failedMtimeMs: held ? stamp : null
      },
      cursor: { byteOffset: stamp, mtimeMs: indexed.mtimeMs, sizeBytes: stamp },
      cutoffMs: null
    })

  expect([decide(await observe(true)), decide(await observe(false))]).not.toContain('skip')
  // Three failed reads hold the unchanged source out, and the grown log releases it.
  expect([decide(indexed, true), decide(await observe(true), true)]).toEqual(['skip', 'any'])
})

it('refuses store metadata that is not valid UTF-8 and keeps a written replacement character', async () => {
  const title = (bytes: number[]) =>
    Buffer.concat([Buffer.from('{"title":"'), Buffer.from(bytes), Buffer.from('"}')])
  await writeFile(join(home, 'written.json'), title([0x61, 0xef, 0xbf, 0xbd, 0xc3, 0xa9]))
  await writeFile(join(home, 'damaged.json'), title([0x61, 0xff]))

  expect(await readVibeStoreJson(join(home, 'written.json'), 1024)).toEqual({ title: 'a\ufffdé' })
  await expect(readVibeStoreJson(join(home, 'damaged.json'), 1024)).rejects.toThrow(SyntaxError)
})
