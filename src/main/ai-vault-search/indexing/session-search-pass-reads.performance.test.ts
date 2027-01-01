// Perf contracts for targeted session-search pass reads, yielding full sweeps,
// byteOffset cursor reuse, and directory-batched committedStat lookups.

import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { NodeSqliteStatement } from '../../sqlite/node-sqlite-statement'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchDirectStore } from '../storage/session-search-direct-store'
import { PARTIAL_FILE_CURSOR } from '../storage/session-search-file-cursor'
import { SessionSearchStore } from '../storage/session-search-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { openSessionSearchIndexerHarness } from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'
import { userRecord } from './session-search-transcript-fixtures'

const BASE_MTIME_MS = 1_750_000_000_000
const SEEDED_HISTORY_COUNT = 1_200

afterEach(() => {
  vi.restoreAllMocks()
})

async function writeClaudeTranscript(dir: string, index: number, mtimeMs: number): Promise<string> {
  const sessionId = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  const filePath = join(dir, `${sessionId}.jsonl`)
  const body = `${userRecord(index, `session pass read test message ${index}`, sessionId)}\n`
  await writeFile(filePath, body)
  const at = new Date(mtimeMs)
  await utimes(filePath, at, at)
  return filePath
}

function seedHistoricalFiles(
  dbPath: string,
  entries: readonly {
    path: string
    mtimeMs: number
    sizeBytes?: number
    byteOffset?: number
    dev?: number
    ino?: number
    state?: 'current' | 'due' | 'failed'
  }[]
): void {
  const seed = new SessionSearchStore(dbPath)
  try {
    const db = seed.connection
    const insert = db.prepare(
      `INSERT INTO files(path, dev, ino, byte_offset, mtime_ms, size_bytes, state)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const [index, entry] of entries.entries()) {
        const size = entry.sizeBytes ?? 128
        insert.run(
          entry.path,
          entry.dev ?? 1,
          entry.ino ?? 10_000 + index,
          entry.byteOffset ?? size,
          entry.mtimeMs,
          size,
          entry.state ?? 'current'
        )
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    seed.close()
  }
}

it('uses targeted lookups and mtime-indexed retirement on recent passes', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-search-pass-reads-recent')
  const dbPath = join(harness.root, 'search.sqlite')
  // Keep historical rows outside harness.root (the isolated orcaJournalDbPath directory).
  const otherRoot = `${harness.root}-other-claude`
  const deletedPath = join(harness.claudeProjectDir, 'deleted-recent.jsonl')
  const errors: unknown[] = []
  let store = new SessionSearchDirectStore(dbPath, (error) => errors.push(error))
  let unregister = registerSessionSearchIndexConsumer(store)
  try {
    await mkdir(harness.claudeProjectDir, { recursive: true })
    const livePaths = await Promise.all(
      [0, 1, 2, 3].map((index) =>
        writeClaudeTranscript(harness.claudeProjectDir, index, BASE_MTIME_MS + index * 60_000)
      )
    )
    await store.prepare()

    // Initial full sweep indexes the 4 live transcripts before seeding historical rows.
    await runSessionSearchPass({
      store,
      roots: harness.roots,
      full: true,
      recentPerAgent: 2,
      listings: new SessionSearchDirectoryListings()
    })
    unregister()
    store.close()
    await store.retired()

    // Seed a deleted recent row plus 1,200 older rows under another root.
    seedHistoricalFiles(dbPath, [
      { path: deletedPath, mtimeMs: BASE_MTIME_MS + 500_000 },
      ...Array.from({ length: SEEDED_HISTORY_COUNT }, (_, index) => ({
        path: join(otherRoot, `older-${String(index).padStart(4, '0')}.jsonl`),
        mtimeMs: BASE_MTIME_MS - 1_000_000 + index
      }))
    ])
    store = new SessionSearchDirectStore(dbPath, (error) => errors.push(error))
    unregister = registerSessionSearchIndexConsumer(store)
    await store.prepare()

    const filesSpy = vi.spyOn(store, 'files')
    const filesByPathsSpy = vi.spyOn(store, 'filesByPaths')
    const recentRetirementSpy = vi.spyOn(store, 'recentRetirementPaths')
    const indexedFileSpy = vi.spyOn(store, 'indexedFile')

    await runSessionSearchPass({
      store,
      roots: harness.roots,
      full: false,
      recentPerAgent: 2,
      listings: new SessionSearchDirectoryListings()
    })

    expect(errors).toEqual([])
    expect(filesSpy).toHaveBeenCalledTimes(0)
    expect(filesByPathsSpy).toHaveBeenCalledTimes(1)
    expect(filesByPathsSpy.mock.calls[0]?.[0].length).toBeLessThanOrEqual(4)
    expect(recentRetirementSpy).toHaveBeenCalledTimes(1)
    expect(indexedFileSpy).toHaveBeenCalledTimes(0)
    expect(store.filesByPaths([deletedPath])).toEqual([])
    expect(store.filesByPaths(livePaths)).toHaveLength(4)
    expect(store.files()).toHaveLength(SEEDED_HISTORY_COUNT + 4)
  } finally {
    unregister()
    store.close()
    await store.retired()
    await harness.cleanup()
  }
})

it('yields across pages on full sweeps without N+1 indexedFile queries', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-search-pass-reads-full')
  const dbPath = join(harness.root, 'search.sqlite')
  const otherRoot = `${harness.root}-other-claude`
  const partialPath = join(otherRoot, 'partial-row.jsonl')
  const errors: unknown[] = []
  let store = new SessionSearchDirectStore(dbPath, (error) => errors.push(error))
  let unregister = registerSessionSearchIndexConsumer(store)
  try {
    await mkdir(harness.claudeProjectDir, { recursive: true })
    await writeClaudeTranscript(harness.claudeProjectDir, 0, BASE_MTIME_MS)
    await store.prepare()

    // Index the live transcript first so the subsequent full sweep exercises steady-state skips.
    await runSessionSearchPass({
      store,
      roots: harness.roots,
      full: true,
      recentPerAgent: 2,
      listings: new SessionSearchDirectoryListings()
    })
    unregister()
    store.close()
    await store.retired()

    seedHistoricalFiles(dbPath, [
      { path: partialPath, mtimeMs: BASE_MTIME_MS - 1_000, byteOffset: PARTIAL_FILE_CURSOR },
      ...Array.from({ length: SEEDED_HISTORY_COUNT }, (_, index) => ({
        path: join(otherRoot, `hist-${String(index).padStart(4, '0')}.jsonl`),
        mtimeMs: BASE_MTIME_MS - 1_000_000 + index
      }))
    ])
    store = new SessionSearchDirectStore(dbPath, (error) => errors.push(error))
    unregister = registerSessionSearchIndexConsumer(store)
    await store.prepare()

    let interleaved = false
    const timer = setImmediate(() => {
      interleaved = true
    })
    const pagedRows = await store.filesPaged()
    clearImmediate(timer)
    expect(interleaved).toBe(true)
    expect(pagedRows).toHaveLength(SEEDED_HISTORY_COUNT + 2)
    expect(pagedRows.find((row) => row.path === partialPath)?.byteOffset).toBeNull()
    expect(pagedRows.every((row) => row.byteOffset !== undefined)).toBe(true)

    const filesSpy = vi.spyOn(store, 'files')
    const filesPagedSpy = vi.spyOn(store, 'filesPaged')
    const indexedFileSpy = vi.spyOn(store, 'indexedFile')

    await runSessionSearchPass({
      store,
      roots: harness.roots,
      full: true,
      recentPerAgent: 2,
      listings: new SessionSearchDirectoryListings()
    })

    expect(errors).toEqual([])
    expect(filesSpy).toHaveBeenCalledTimes(0)
    expect(filesPagedSpy).toHaveBeenCalledTimes(1)
    expect(indexedFileSpy).toHaveBeenCalledTimes(0)
  } finally {
    unregister()
    store.close()
    await store.retired()
    await harness.cleanup()
  }
})

it('batches committedStat directory lookups and invalidates cleanly', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-search-pass-stat-cache')
  const dbPath = join(harness.root, 'search.sqlite')
  const dirA = join(harness.root, 'dir-a')
  const nestedDir = join(dirA, 'nested')
  const siblingDir = join(harness.root, 'dir-a-sibling')
  const errors: unknown[] = []
  const store = new SessionSearchDirectStore(dbPath, (error) => errors.push(error))
  try {
    const dirAFiles = Array.from({ length: 20 }, (_, index) =>
      join(dirA, `file-${String(index).padStart(2, '0')}.jsonl`)
    )
    const nestedFile = join(nestedDir, 'nested-0.jsonl')
    const siblingFile = join(siblingDir, 'sibling-0.jsonl')
    seedHistoricalFiles(dbPath, [
      ...dirAFiles.map((path, index) => ({
        path,
        mtimeMs: BASE_MTIME_MS + index,
        sizeBytes: 256 + index,
        dev: 7,
        ino: 500 + index
      })),
      { path: nestedFile, mtimeMs: BASE_MTIME_MS + 100, sizeBytes: 512, dev: 7, ino: 901 },
      { path: siblingFile, mtimeMs: BASE_MTIME_MS + 200, sizeBytes: 640, dev: 7, ino: 902 }
    ])
    await store.prepare()

    const allSpy = vi.spyOn(NodeSqliteStatement.prototype, 'all')
    const getSpy = vi.spyOn(NodeSqliteStatement.prototype, 'get')

    for (let round = 0; round < 2; round++) {
      for (const [index, path] of dirAFiles.entries()) {
        expect(store.committedStat(path)).toEqual({
          mtimeMs: BASE_MTIME_MS + index,
          sizeBytes: 256 + index,
          identity: { dev: 7, ino: 500 + index }
        })
      }
    }
    for (let missing = 0; missing < 5; missing++) {
      expect(store.committedStat(join(dirA, `missing-${missing}.jsonl`))).toBeUndefined()
    }
    // 45 lookups in dirA execute a single bounded range query and zero point queries.
    expect(allSpy).toHaveBeenCalledTimes(1)
    expect(getSpy).toHaveBeenCalledTimes(0)

    expect(store.committedStat(nestedFile)).toEqual({
      mtimeMs: BASE_MTIME_MS + 100,
      sizeBytes: 512,
      identity: { dev: 7, ino: 901 }
    })
    expect(store.committedStat(siblingFile)).toEqual({
      mtimeMs: BASE_MTIME_MS + 200,
      sizeBytes: 640,
      identity: { dev: 7, ino: 902 }
    })

    // Mutations evict only the affected directory bucket immediately.
    const [firstFile, secondFile, thirdFile] = dirAFiles
    store.setFileState(firstFile, 'due')
    expect(store.committedStat(firstFile)).toBeUndefined()
    expect(store.committedStat(secondFile)).toBeDefined()

    store.removeFile(secondFile)
    expect(store.committedStat(secondFile)).toBeUndefined()

    // shrinkMemory clears the directory cache so memory is never retained between passes.
    store.shrinkMemory()
    allSpy.mockClear()
    getSpy.mockClear()
    expect(store.committedStat(thirdFile)).toEqual({
      mtimeMs: BASE_MTIME_MS + 2,
      sizeBytes: 258,
      identity: { dev: 7, ino: 502 }
    })
    expect(allSpy).toHaveBeenCalledTimes(1)
    expect(getSpy).toHaveBeenCalledTimes(0)
    expect(errors).toEqual([])
  } finally {
    store.close()
    await store.retired()
    await harness.cleanup()
  }
})
