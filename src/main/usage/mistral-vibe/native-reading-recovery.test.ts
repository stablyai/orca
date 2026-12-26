import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installVibeHistoryFixture } from '../../native-chat/transcript-history/mistral-vibe/vibe-history-reader.test-fixture'
import { readVibeSessionReadings } from './session-readings'
import { readUsageSourceCache, writeUsageSourceCache } from '../cache/usage-source-cache-file'
import type { VibeSessionReading } from './session-reader'
import { scanMistralVibeUsage } from './scanner'
import { appendVibeLedgerBatch } from './ledger-append'

let root: string
let directory: string
let catalog: string
let key: object
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vibe-native-recovery-'))
  directory = join(root, 'logs', 'session', 'unified', 's')
  const journal = join(directory, 'journal', '0000000000000001.jsonl')
  await mkdir(dirname(journal), { recursive: true })
  const current = JSON.stringify({
    layout: 'log',
    store_format: 'mistral.vibe.unified-session-store/v1',
    session_id: 's',
    generation: '0000000000000001',
    snapshot_sequence: 0
  })
  await writeFile(join(directory, 'CURRENT'), current)
  await writeFile(journal, '{}\n')
  await writeFile(join(directory, 'usage'), '40')
  const info = await stat(journal, { bigint: true })
  key = {
    current_sha256: createHash('sha256').update(current).digest('hex'),
    journal_path: 'journal/0000000000000001.jsonl',
    journal_size: Number(info.size),
    journal_mtime_ns: String(info.mtimeNs)
  }
  catalog = join(dirname(directory), '.session-index.json')
  await installVibeHistoryFixture(root)
  const script = join(root, 'reader.cjs')
  const source = (await readFile(script, 'utf8'))
    .replace(
      'const sessionId = params.sessionId',
      `if (fs.existsSync(${JSON.stringify(join(root, 'old-reader'))})) {
      process.stdout.write(JSON.stringify({id,error:{message:'Upgrade reader',data:{harnessCode:'store_requires_newer_reader'}}}) + '\\n'); return
    }
    const sessionId = params.sessionId`
    )
    .replace('result = {items:[]}', "result = {items:[{turnId:'one'},{turnId:'two'}]}")
  await writeFile(script, source)
  vi.stubEnv('PATH', root + delimiter + process.env.PATH)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
const scan = () => readVibeSessionReadings([root], undefined, root)
async function index(inputTokens: number) {
  await writeFile(
    catalog,
    JSON.stringify({
      catalog_version: 1,
      entries: [
        {
          session_id: 's',
          session: {
            id: 's',
            createdAt: 1000,
            updatedAt: 2000,
            tokenUsage: { inputTokens, outputTokens: 0 }
          },
          metadata: { active_model: 'model', cwd: root },
          key
        }
      ]
    })
  )
}

it.skipIf(process.platform === 'win32').each([32, 48])(
  'preserves native counters and turns when a metadata-matching catalog reports %i tokens',
  async (catalogTokens) => {
    await index(catalogTokens)
    const cold = (await scan()).readings.get('s')!
    expect(cold.event.totalTokens).toBe(40)
    expect(cold.turns).toBe(2)
    expect((await scan()).readings.get('s')).toEqual(cold)
    await appendVibeLedgerBatch({
      home: root,
      userData: root,
      openedAt: 0,
      heads: [],
      events: [
        {
          sessionId: 's',
          turnId: 'one',
          eventKey: 's:one:5:0',
          timestamp: '1970-01-01T00:00:02.000Z',
          cwd: null,
          model: null,
          inputTokens: 5,
          cachedInputTokens: 0,
          outputTokens: 0,
          totalTokens: 5,
          reasoningOutputTokens: 0,
          previousCounts: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
          token: 'one',
          receivedAt: 1
        }
      ]
    })
    const report = await scanMistralVibeUsage([], [root], undefined, [], root)
    expect(report.sessions[0]).toMatchObject({ totalTokens: 40, eventCount: 2 })
    expect(report.sessions[0].modelBreakdown.reduce((sum, row) => sum + row.eventCount, 0)).toBe(2)
    expect(report.dailyAggregates.reduce((sum, row) => sum + row.eventCount, 0)).toBe(2)
  }
)

it.skipIf(process.platform === 'win32')(
  'retries an unchanged store after the reader becomes compatible and invalidates old negative caches',
  async () => {
    await index(40)
    await writeFile(join(root, 'old-reader'), '')
    const fallback = (await scan()).readings.get('s')!
    expect(fallback.event.totalTokens).toBe(40)
    expect(fallback.turns).toBe(0)
    await rm(join(root, 'old-reader'))
    const recovered = (await scan()).readings.get('s')!
    expect(recovered.event.totalTokens).toBe(40)
    expect(recovered.turns).toBe(2)
    const cache = {
      path: join(root, 'orca-mistral-vibe-native-sources.json'),
      schemaVersion: 2,
      worktreeFingerprint: null
    }
    const old = await readUsageSourceCache<{ reading: VibeSessionReading | null }>(cache)
    expect(old).toHaveLength(1)
    await writeUsageSourceCache(
      { ...cache, schemaVersion: 1 },
      old.map((row) => ({ ...row, reading: null }))
    )
    expect((await scan()).readings.get('s')?.turns).toBe(2)
  }
)
