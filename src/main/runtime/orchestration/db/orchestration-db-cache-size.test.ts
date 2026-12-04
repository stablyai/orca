import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { OrchestrationDb } from './orchestration-db'
import { closeOrchestrationReader, connectionFor } from './reader-worker/orchestration-reader-entry'

// Negative cache_size is KiB. This caps the cache at 64 MiB (#40821).
const WORKER_LIST_CACHE_KIB = -65536

let db: OrchestrationDb | undefined
const readerTempDirs: string[] = []

afterEach(() => {
  db?.close()
  db = undefined
  closeOrchestrationReader()
  readerTempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('orchestration connection cache', () => {
  it('uses the configured worker-list cache size', () => {
    db = new OrchestrationDb(':memory:')

    const cacheKiB = db.db.pragma('cache_size', { simple: true })

    expect(cacheKiB).toBe(WORKER_LIST_CACHE_KIB)
  })

  it('uses the configured worker-list cache size on the file-backed reader connection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-orch-reader-cache-'))
    readerTempDirs.push(dir)
    const filename = join(dir, 'orchestration.db')
    new Database(filename).close()

    const reader = connectionFor(filename)

    expect(Number(reader.db.pragma('cache_size', { simple: true }))).toBe(WORKER_LIST_CACHE_KIB)
  })
})
