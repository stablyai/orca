import { mkdir, readFile, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { codexUsageAggregation } from '../../../../src/main/codex-usage/codex-usage-aggregation'
import { CodexUsageStore } from '../../../../src/main/codex-usage/store'
import { stopUsageScanWorker } from '../../../../src/main/usage/scan-worker/usage-scan-worker-spawn'
import { UsageCacheSnapshotWriter } from '../../../../src/main/usage/cache/usage-cache-snapshot-writer'
import { Worker } from 'node:worker_threads'
import { sealSessionDailyProjection } from '../../../../src/main/usage/reporting/session-daily-projection'
import { SessionDailyBuilder } from '../../../../src/main/usage/reporting/session-daily-builder'
import type { CodexUsageDailyAggregate } from '../../../../src/main/codex-usage/types'

const [mode, scenario, variant] = process.argv.slice(2)
const root = join(process.cwd(), 'out/bot-usage/evaluation/data', scenario)
const file = join(root, variant, 'orca-codex-usage.json')
const memory = () => ({
  ...process.memoryUsage(),
  maxRSSBytes: process.resourceUsage().maxRSS * 1024
})
const gc = () => global.gc?.()
const out = (value: unknown) => console.log(JSON.stringify(value))

async function main() {
  if (mode === 'generate') {
    const extreme = scenario.startsWith('extreme')
    const varied = scenario !== 'extreme'
    const sessionCount = extreme ? 10000 : 60
    const eventsPerDay = extreme ? 1 : 100
    const accumulator = codexUsageAggregation.createAccumulator()
    for (let session = 0; session < sessionCount; session++) {
      for (let day = 1; day <= 30; day++) {
        for (let event = 0; event < eventsPerDay; event++) {
          accumulator.add({
            sessionId: `session-${session}`,
            timestamp: `2026-12-${String(day).padStart(2, '0')}T12:00:00Z`,
            day: `2026-12-${String(day).padStart(2, '0')}`,
            eventKey: `${session}-${day}-${event}`,
            model: extreme || session % 2 === 0 ? 'gpt-5.6' : 'gpt-6-sol',
            cwd: null,
            projectKey: extreme ? 'folder' : `folder-${Math.floor(session / 6)}`,
            projectLabel: extreme ? 'folder' : `folder-${Math.floor(session / 6)}`,
            repoId: null,
            worktreeId: null,
            inputTokens: varied ? 100 + (session % 997) * 11 + day * 3 + (event % 7) : 100,
            cachedInputTokens: varied
              ? Math.min(100 + (session % 997) * 11 + day * 3 + (event % 7), 60 + (session % 97))
              : 60,
            outputTokens: varied ? 20 + ((session * day) % 181) + (event % 11) : 20,
            reasoningOutputTokens: 8,
            totalTokens:
              (varied ? 100 + (session % 997) * 11 + day * 3 + (event % 7) : 100) +
              (varied ? 20 + ((session * day) % 181) + (event % 11) : 20),
            hasInferredPricing: false,
            longContextInputTokens: 0,
            longContextCachedInputTokens: 0,
            longContextOutputTokens: 0
          })
        }
      }
    }
    const rollup = accumulator.finalize()
    const coarse = new Map<string, CodexUsageDailyAggregate>()
    codexUsageAggregation.mergeDailyAggregates(
      coarse,
      rollup.dailyAggregates.map((row) => ({ ...row, sessionId: undefined }))
    )
    const dailyCoarse = [...coarse.values()]
    const builder = new SessionDailyBuilder('codex')
    for (const row of rollup.dailyAggregates) {
      builder.add(row)
    }
    const expectedRows = rollup.dailyAggregates.filter((row) => row.day <= '2026-12-07')
    await mkdir(root, { recursive: true })
    await writeFile(
      join(root, 'expected.json'),
      JSON.stringify({
        bot: expectedRows
          .filter((row) => Number(row.sessionId!.slice(8)) < (extreme ? 1 : 6))
          .reduce((n, row) => n + row.totalTokens, 0),
        host: expectedRows.reduce((n, row) => n + row.totalTokens, 0)
      })
    )
    const sessionDaily = sealSessionDailyProjection(builder.finish(rollup.sessions, dailyCoarse), {
      lastScanStartedAt: 1,
      lastScanCompletedAt: 2
    })
    for (const [label, dailyAggregates] of [
      ['initial', rollup.dailyAggregates],
      ['main', dailyCoarse],
      ['compact', dailyCoarse]
    ] as const) {
      const folder = join(root, label)
      await mkdir(folder, { recursive: true })
      const serialized = JSON.stringify({
        schemaVersion: 7,
        worktreeFingerprint: '[]',
        sessions: rollup.sessions,
        dailyAggregates,
        ...(label === 'compact' ? { sessionDaily } : {}),
        scanState: {
          enabled: false,
          lastScanStartedAt: 1,
          lastScanCompletedAt: 2,
          lastScanError: null
        }
      })
      await writeFile(join(folder, 'orca-codex-usage.json'), serialized)
      out({
        mode,
        scenario,
        variant: label,
        sessions: sessionCount,
        deduplicatedEvents: sessionCount * 30 * eventsPerDay,
        days: 30,
        dailyRows: dailyAggregates.length,
        dailyJsonBytes: Buffer.byteLength(JSON.stringify(dailyAggregates)),
        persistedBytes: Buffer.byteLength(serialized)
      })
    }
    return
  }
  if (mode === 'load') {
    gc()
    const baseline = memory()
    const store = new CodexUsageStore({
      userDataPath: join(root, variant),
      signal: new AbortController().signal,
      readCatalog: async () => ({ repoIds: [], worktreesByRepo: [] }),
      claudeProfileDirs: async () => [],
      openCodeAccountDataDirs: async () => [],
      telemetry: { isEnabled: async () => false, capture: async () => true }
    })
    const start = performance.now()
    await store.whenLoaded()
    const loadMs = performance.now() - start
    gc()
    const loaded = memory()
    const count = scenario.startsWith('extreme') ? 1 : 6
    const query = {
      from: '2026-12-01',
      to: '2026-12-07',
      excludedSessionIds: [],
      claims: Array.from({ length: count }, (_, i) => ({
        sessionId: `session-${i}`,
        entityId: `chat-${i}`,
        chatId: `chat-${i}`,
        kind: 'chat' as const
      }))
    }
    const first = performance.now()
    const response = await store.getBotUsage(query)
    const firstQueryMs = performance.now() - first
    const expected = JSON.parse(await readFile(join(root, 'expected.json'), 'utf8'))
    if (
      variant !== 'main' &&
      (response.total?.totalTokens !== expected.bot ||
        response.unmatchedHostUsage?.totalTokens !== expected.host - expected.bot)
    ) {
      throw new Error(
        JSON.stringify({
          error: 'Accounting parity failed',
          expected,
          actual: {
            tokens: response.total?.totalTokens,
            unmatched: response.unmatchedHostUsage?.totalTokens
          }
        })
      )
    }
    const samples: number[] = []
    for (let i = 0; i < 101; i++) {
      const at = performance.now()
      await store.getBotUsage(query)
      samples.push(performance.now() - at)
    }
    samples.sort((a, b) => a - b)
    gc()
    const queried = memory()
    out({
      mode,
      scenario,
      variant,
      baseline,
      loaded,
      queried,
      loadMs,
      firstQueryMs,
      warmQueryMedianMs: samples[50],
      responseBytes: Buffer.byteLength(JSON.stringify(response)),
      tokens: response.total?.totalTokens,
      unmatchedTokens: response.unmatchedHostUsage?.totalTokens
    })
    await store.flush()
    await stopUsageScanWorker()
    return
  }
  if (mode === 'persist') {
    const report = JSON.parse(await readFile(file, 'utf8'))
    gc()
    const before = memory()
    let serializeMs = 0,
      bytes = 0
    const writer = new UsageCacheSnapshotWriter('[measurement]', () =>
      join(root, variant, 'write-measured.json')
    )
    const at = performance.now()
    await writer.write(() => {
      const start = performance.now()
      const text = JSON.stringify(report)
      serializeMs = performance.now() - start
      bytes = Buffer.byteLength(text)
      return text
    })
    const writeMs = performance.now() - at
    const peak = memory()
    await writer.flush()
    gc()
    out({
      mode,
      scenario,
      variant,
      before,
      peak,
      retained: memory(),
      serializeMs,
      writeMs,
      bytes,
      persistedBytes: (await stat(join(root, variant, 'write-measured.json'))).size
    })
    return
  }
  if (mode === 'transfer') {
    gc()
    const baseline = memory()
    const at = performance.now()
    const worker = new Worker(
      `const { parentPort, workerData }=require('node:worker_threads'); const fs=require('node:fs'); const report=JSON.parse(fs.readFileSync(workerData,'utf8')); parentPort.postMessage({workerMemory:process.memoryUsage(), sessions:report.sessions, dailyAggregates:report.dailyAggregates, sessionDaily:report.sessionDaily});`,
      { eval: true, workerData: file }
    )
    const response = await new Promise<{
      workerMemory: NodeJS.MemoryUsage
      sessions: unknown[]
      dailyAggregates: unknown[]
      sessionDaily?: { rowCount: number }
    }>((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
    })
    const transferMs = performance.now() - at
    gc()
    const received = memory()
    out({
      mode,
      scenario,
      variant,
      baseline,
      received,
      workerMemory: response.workerMemory,
      transferMs,
      sessions: response.sessions.length,
      dailyRows: response.dailyAggregates.length,
      sessionDailyRows: response.sessionDaily?.rowCount
    })
    await worker.terminate()
    return
  }
  throw new Error(`Unknown mode ${mode}`)
}
const keepAlive = setInterval(() => {}, 1000)
main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => clearInterval(keepAlive))
