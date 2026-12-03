import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from './orchestration-db'

// Negative cache_size is KiB. This caps the cache at 64 MiB (#40821).
const WORKER_LIST_CACHE_KIB = -65536

let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

describe('orchestration connection cache', () => {
  it('uses the configured worker-list cache size', () => {
    db = new OrchestrationDb(':memory:')

    const cacheKiB = db.db.pragma('cache_size', { simple: true })

    expect(cacheKiB).toBe(WORKER_LIST_CACHE_KIB)
  })
})
