import { it, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canKeepUsageSourceCache,
  loadUsageSourceCache,
  writeUsageSourceCache
} from '../usage/cache/usage-source-cache-file'
import { normalizeMuseUsagePersistedFiles } from './persisted-file-normalization'
import type { MuseUsagePersistedFile } from './types'

it('persists missing Muse attribution fields once before reusing the gzip cache', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-cache-'))
  const ref = { path: join(directory, 'sources'), schemaVersion: 2, worktreeFingerprint: '[]' }
  try {
    await writeUsageSourceCache(ref, [
      {
        path: 'session.jsonl',
        mtimeMs: 1,
        size: 8,
        sessions: [],
        dailyAggregates: [],
        ownedEventKeys: ['k'.repeat(70_000)],
        hasDeferredClaims: false,
        sessionCwd: null
      }
    ])
    const old = await loadUsageSourceCache<MuseUsagePersistedFile>(ref, 'batched')
    const repaired = normalizeMuseUsagePersistedFiles(old.sources)
    expect(repaired[0].inheritedCwd).toBeNull()
    expect(await canKeepUsageSourceCache(ref.path, old, repaired)).toBe(false)
    await writeUsageSourceCache(ref, repaired)
    const current = await loadUsageSourceCache<MuseUsagePersistedFile>(ref, 'batched')
    const unchanged = normalizeMuseUsagePersistedFiles(current.sources)
    expect(await canKeepUsageSourceCache(ref.path, current, unchanged)).toBe(true)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
