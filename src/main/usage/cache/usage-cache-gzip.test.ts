import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let shortReadBytes: number | null = null

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof FsPromises.open>) => {
      const handle = await actual.open(...args)
      if (shortReadBytes === null) {
        return handle
      }
      const limit = shortReadBytes
      const origRead = handle.read.bind(handle)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrows handle.read only to simulate legal 1-byte short metadata reads in test.
      handle.read = (async (
        buffer: Uint8Array,
        offset?: number,
        length?: number,
        position?: number | null
      ) => {
        const capped = typeof length === 'number' ? Math.min(length, limit) : length
        return origRead(buffer, offset ?? 0, capped ?? buffer.byteLength, position ?? null)
      }) as typeof handle.read
      return handle
    }
  }
})

import { decodedUsageCacheText, publishGzipUsageCache } from './usage-cache-gzip'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-usage-cache-gzip-'))
  shortReadBytes = null
})

afterEach(() => {
  shortReadBytes = null
  rmSync(directory, { recursive: true, force: true })
})

describe('decodedUsageCacheText short metadata reads', () => {
  it('decodes a complete gzip cache when 2-byte magic and 4-byte footer return 1 byte per read', async () => {
    const file = join(directory, 'sources.json')
    const payload = JSON.stringify({
      schemaVersion: 7,
      worktreeFingerprint: 'w',
      sources: Array.from({ length: 400 }, (_, i) => ({ path: `/p/${'x'.repeat(200)}/${i}`, n: i }))
    })
    expect(await publishGzipUsageCache(file, [payload])).toBe(true)

    shortReadBytes = 1
    let decoded = ''
    for await (const chunk of decodedUsageCacheText(file)) {
      decoded += chunk
    }
    expect(decoded).toBe(payload)
  })
})

describe('publishGzipUsageCache plain-size limit', () => {
  it('refuses gzip when initial buffered chunks exceed maxPlainBytes', async () => {
    const singleFile = join(directory, 'single-over-limit.json')
    expect(await publishGzipUsageCache(singleFile, ['x'.repeat(100_000)], 80_000)).toBe(false)
    expect(existsSync(singleFile)).toBe(false)

    const twoChunkFile = join(directory, 'two-chunk-over-limit.json')
    expect(
      await publishGzipUsageCache(twoChunkFile, ['x'.repeat(40_000), 'y'.repeat(50_000)], 80_000)
    ).toBe(false)
    expect(existsSync(twoChunkFile)).toBe(false)

    const utf8File = join(directory, 'utf8-over-limit.json')
    expect(await publishGzipUsageCache(utf8File, ['é'.repeat(45_000)], 80_000)).toBe(false)
    expect(existsSync(utf8File)).toBe(false)
  })

  it('publishes gzip when initial buffered chunks match maxPlainBytes', async () => {
    const file = join(directory, 'exact-limit.json')
    expect(await publishGzipUsageCache(file, ['x'.repeat(80_000)], 80_000)).toBe(true)
    expect(existsSync(file)).toBe(true)
  })
})
