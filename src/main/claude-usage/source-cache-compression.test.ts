import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodedUsageCacheText } from '../usage/cache/usage-cache-gzip'
import { sealUsageCacheJson, verifyUsageCacheJson } from '../usage/cache/usage-cache-json-integrity'
import { readClaudeUsageJson, writeClaudeUsageJson } from './source-cache-compression'

let directory: string
const domain = 'claude-usage-sources-v1'
const source = {
  schemaVersion: 7,
  sources: [{ path: `${'a'.repeat(4095)}😀é\ud800`, ownedDedupeKeys: ['日本語 🌊'.repeat(10_000)] }]
}
const ref = () => ({
  path: join(directory, 'sources.json'),
  schemaVersion: 7,
  worktreeFingerprint: null
})
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-claude-stream-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

it('cross-reads existing protected plain and gzip text and emits the same verified material', async () => {
  const original = sealUsageCacheJson(JSON.stringify(source), domain)
  for (const saved of [Buffer.from(original), gzipSync(original)]) {
    await writeFile(ref().path, saved)
    const loaded = await readClaudeUsageJson(ref().path, domain)
    expect(loaded.verified).toBe(true)
    expect(loaded.parsed).toMatchObject(source)
  }
  await writeClaudeUsageJson(ref(), source, domain, true)
  const saved = await readFile(ref().path)
  const text = saved[0] === 0x1f ? gunzipSync(saved).toString('utf8') : saved.toString('utf8')
  const parsed = JSON.parse(text)
  expect(verifyUsageCacheJson(text, parsed.usageIntegrity, domain)).toBe(true)
  expect(parsed.sources).toEqual(source.sources)
  expect((await readClaudeUsageJson(ref().path, domain)).parsed).toEqual(parsed)
})

it('rejects corruption and partial generations before returning sources', async () => {
  const original = sealUsageCacheJson(JSON.stringify(source), domain)
  const gzip = gzipSync(original)
  const forged = Buffer.from(gzip)
  forged.writeUInt32LE(70_000, forged.length - 4)
  for (const saved of [
    Buffer.from(original.replace('日本語', '日木語')),
    Buffer.from(`${original} null`),
    gzip.subarray(0, -7),
    forged,
    Buffer.concat([gzip, gzip])
  ]) {
    await writeFile(ref().path, saved)
    await expect(readClaudeUsageJson(ref().path, domain)).rejects.toThrow()
  }
})

it('removes only its staging file when compressed publication fails', async () => {
  const { mkdir } = await import('node:fs/promises')
  await mkdir(ref().path)
  await expect(writeClaudeUsageJson(ref(), source, domain, true)).rejects.toThrow()
  expect(await readdir(directory)).toEqual(['sources.json'])
})

it('enables batched JSON parsing for large plain-text Claude usage source caches', async () => {
  const smallPlain = sealUsageCacheJson(JSON.stringify(source), domain)
  await writeFile(ref().path, smallPlain)
  const gzipCallbacks: number[] = []
  const reportedLengths: number[] = []
  let smallText = ''
  for await (const chunk of decodedUsageCacheText(
    ref().path,
    (info) => gzipCallbacks.push(info.size),
    (bytes) => reportedLengths.push(bytes)
  )) {
    smallText += chunk
  }
  expect(smallText).toBe(smallPlain)
  expect(gzipCallbacks).toEqual([])
  expect(reportedLengths).toEqual([Buffer.byteLength(smallPlain)])

  // Gzip caches report both their expected plain byte length and gzip metadata once.
  const smallGzip = gzipSync(smallPlain)
  await writeFile(ref().path, smallGzip)
  const gzipInfoSizes: number[] = []
  const gzipReportedLengths: number[] = []
  let gzipText = ''
  for await (const chunk of decodedUsageCacheText(
    ref().path,
    (info) => gzipInfoSizes.push(info.size),
    (bytes) => gzipReportedLengths.push(bytes)
  )) {
    gzipText += chunk
  }
  expect(gzipText).toBe(smallPlain)
  expect(gzipInfoSizes).toEqual([smallGzip.byteLength])
  expect(gzipReportedLengths).toEqual([Buffer.byteLength(smallPlain)])

  // Build an uncompressed v7 cache >= 24 MiB with multiple records so batched JSON.parse activates.
  const padding = 'p'.repeat(100_000)
  const largeDoc = {
    schemaVersion: 7,
    worktreeFingerprint: null,
    sources: Array.from({ length: 260 }, (_, index) => ({
      path: `file-${index}.jsonl`,
      padding
    }))
  }
  const largePlain = sealUsageCacheJson(JSON.stringify(largeDoc), domain)
  expect(Buffer.byteLength(largePlain)).toBeGreaterThanOrEqual(24 * 1024 * 1024)
  await writeFile(ref().path, largePlain)

  const jsonParseSpy = vi.spyOn(JSON, 'parse')
  try {
    const loaded = await readClaudeUsageJson<{
      usageIntegrity?: string
      schemaVersion: number
      worktreeFingerprint: string | null
      sources: { path: string; padding: string }[]
    }>(ref(), domain)
    expect(loaded.verified).toBe(true)
    expect(loaded.parsed.sources).toHaveLength(260)
    expect(
      jsonParseSpy.mock.calls.some(
        ([text]) => typeof text === 'string' && text.startsWith('[{"path":"file-')
      )
    ).toBe(true)
  } finally {
    jsonParseSpy.mockRestore()
  }

  // Corrupt and truncated gzip handling remains exact.
  await writeFile(ref().path, Buffer.from([0x1f, 0x8b, 0x08]))
  await expect(readClaudeUsageJson(ref(), domain)).rejects.toThrow(
    'Saved usage cache gzip stream is truncated.'
  )
  const badFooter = gzipSync(smallPlain)
  badFooter.writeUInt32LE(1024, badFooter.length - 4)
  await writeFile(ref().path, badFooter)
  await expect(readClaudeUsageJson(ref(), domain)).rejects.toThrow(
    'Saved usage cache gzip length is invalid.'
  )
})
