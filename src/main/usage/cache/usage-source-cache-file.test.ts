import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  readUsageSourceCache,
  scanCachedUsageFiles,
  splitUsageCacheFile,
  usageSourceCachePath,
  writeUsageSourceCache
} from './usage-source-cache-file'

describe('usage source cache file', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'orca-usage-source-cache-'))
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('moves inline records of a legacy cache into the sidecar and returns only the report', async () => {
    const cacheFile = join(directory, 'orca-claude-usage.json')
    const legacy = {
      schemaVersion: 6,
      worktreeFingerprint: '[]',
      processedFiles: [{ path: 'a.jsonl' }],
      sessions: [{ sessionId: 's' }]
    }
    writeFileSync(cacheFile, JSON.stringify(legacy, null, 2))

    const result = await splitUsageCacheFile({ cacheFile, sourceKey: 'processedFiles' })

    expect(result.migrated).toBe(true)
    expect(JSON.parse(result.reportText ?? '')).toEqual({
      schemaVersion: 6,
      worktreeFingerprint: '[]',
      sessions: [{ sessionId: 's' }]
    })
    expect(JSON.parse(readFileSync(usageSourceCachePath(cacheFile), 'utf-8'))).toEqual({
      schemaVersion: 6,
      worktreeFingerprint: '[]',
      sources: [{ path: 'a.jsonl' }]
    })
  })

  it('gzips large ownership records and still reads plain files, preserving JSON values and Unicode', async () => {
    const ref = {
      path: join(directory, 'sources.json'),
      schemaVersion: 7,
      worktreeFingerprint: 'w'
    }
    const label = `${'a'.repeat(4095)}😀é\n"\\\u0000\ud800`
    const shared = { totalTokens: 29 }
    const sources = [
      {
        path: label,
        ownedEventKeys: Array.from({ length: 1600 }, () => label),
        hasDeferredClaims: true,
        parseResumeState: { parsedBytes: 123, headDigest: 'head', boundaryDigest: 'tail' },
        dailyAggregates: [shared, shared],
        optional: undefined,
        extra: [undefined, Infinity],
        packed: { toJSON: () => ({ ownedTokenColumns: [29, null] }) }
      }
    ]
    await writeUsageSourceCache(ref, sources)
    const written = readFileSync(ref.path)
    expect([...written.subarray(0, 2)]).toEqual([0x1f, 0x8b])
    const saved = gunzipSync(written).toString('utf8')
    expect(saved).not.toContain('optional')
    expect(JSON.parse(saved).sources[0].extra).toEqual([null, null])
    expect(await readUsageSourceCache(ref)).toEqual([
      {
        path: label,
        ownedEventKeys: Array.from({ length: 1600 }, () => label),
        hasDeferredClaims: true,
        parseResumeState: { parsedBytes: 123, headDigest: 'head', boundaryDigest: 'tail' },
        dailyAggregates: [{ totalTokens: 29 }, { totalTokens: 29 }],
        extra: [null, null],
        packed: { ownedTokenColumns: [29, null] }
      }
    ])

    const prefix = '{"schemaVersion":7,"worktreeFingerprint":"w","sources":[{"path":"'
    const padding = 'p'.repeat(65535 - Buffer.byteLength(prefix))
    writeFileSync(ref.path, `${prefix}${padding}😀é"}]}`)
    expect(await readUsageSourceCache(ref)).toEqual([{ path: `${padding}😀é` }])
  })

  it('never reuses a source prefix from a truncated or trailing-invalid document', async () => {
    const ref = {
      path: join(directory, 'sources.json'),
      schemaVersion: 7,
      worktreeFingerprint: 'w'
    }
    const complete = '{"schemaVersion":7,"worktreeFingerprint":"w","sources":[{"tokens":29}]}'
    for (const text of [complete.slice(0, -1), `${complete} null`, `${complete} garbage`]) {
      writeFileSync(ref.path, text)
      expect(await readUsageSourceCache(ref)).toEqual([])
    }
  })

  it('drops entries that are not records so one bad entry cannot fail every later scan', async () => {
    const ref = {
      path: join(directory, 'sources.json'),
      schemaVersion: 7,
      worktreeFingerprint: 'w'
    }
    writeFileSync(
      ref.path,
      '{"schemaVersion":7,"worktreeFingerprint":"w","sources":[null,7,["a.jsonl"],{"path":"a.jsonl"}]}'
    )
    expect(await readUsageSourceCache(ref)).toEqual([{ path: 'a.jsonl' }])
  })

  it('requires a rewrite when an unchanged scan finds its cache truncated', async () => {
    const ref = {
      path: join(directory, 'sources.json'),
      schemaVersion: 7,
      worktreeFingerprint: '[]'
    }
    await writeUsageSourceCache(ref, [{ path: 'a.jsonl', ownedEventKeys: ['turn'] }])
    const intact = await scanCachedUsageFiles(ref, (previous) =>
      Promise.resolve({ processedFiles: [...previous] })
    )
    expect(intact.needsWrite).toBe(false)

    const { needsWrite } = await scanCachedUsageFiles(ref, (previous) => {
      writeFileSync(ref.path, '{"schemaVersion":')
      return Promise.resolve({ processedFiles: [...previous] })
    })

    expect(needsWrite).toBe(true)
  })

  it('keeps the prior cache and removes the partial temp when encoding fails after writing', async () => {
    const ref = {
      path: join(directory, 'sources.json'),
      schemaVersion: 7,
      worktreeFingerprint: 'w'
    }
    await writeUsageSourceCache(ref, [{ totalTokens: 29 }])
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    await expect(
      writeUsageSourceCache(ref, [{ path: 'a'.repeat(2_000_000) }, cyclic])
    ).rejects.toThrow()
    expect(await readUsageSourceCache(ref)).toEqual([{ totalTokens: 29 }])
    expect(readdirSync(directory)).toEqual(['sources.json'])
  })
})
