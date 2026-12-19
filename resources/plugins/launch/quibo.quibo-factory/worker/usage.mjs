// Token and cost rollup from local agent transcripts, plus the totals tickets report.
import { MissingDsnError, openReader } from './reader.mjs'
import { PgReaderError } from './quibo-core.mjs'
import { sampleMode } from './sample-mode.mjs'
import { isRecord } from './ticket-card.mjs'
import { createUsageScanner, rollUp, usageAccounts, usageCsv } from './quibo-usage.mjs'

const DEFAULT_DAYS = 30
const DEFAULT_EUR_PER_USD = 0.92
// Keeps the reply within the panel's size limit.
const ROW_LIMIT = 200

const positive = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback)

function reportedTicket(row) {
  const body = isRecord(row.body) ? row.body : {}
  const number = (value) => (Number.isFinite(value) && value > 0 ? value : null)
  return { id: String(row.id), flow: row.flow || null, tokens: number(body.tokens), costUsd: number(body.costUsd) }
}

function sampleEntries(now) {
  return [
    ['Sample account A', 'ET-9901', 0, 'claude-sample', 42_000, 6_100, 310_000, 0.71],
    ['Sample account A', 'ET-9902', 1, 'claude-sample', 18_500, 2_400, 96_000, 0.24],
    ['Sample account B', 'ET-9901', 1, 'codex-sample', 30_200, 4_800, 51_000, 0.33],
    ['Sample account B', '', 2, 'codex-sample', 7_900, 900, 12_000, 0.08]
  ].map(([account, ticket, daysAgo, model, input, output, cached, costUsd]) => ({
    timestamp: new Date(now - daysAgo * 86_400_000).toISOString(),
    account,
    model,
    cwd: null,
    gitBranch: ticket,
    input,
    output,
    cached,
    costUsd
  }))
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function createUsage(orca) {
  const scan = createUsageScanner()

  async function setting(key) {
    return String((await orca.settings.get(key)) ?? '').trim()
  }

  async function tickets(sample) {
    try {
      const reader = await openReader(await setting('envFile'), sample)
      try {
        return { rows: (await reader.tickets(1000)).map(reportedTicket), error: null }
      } finally {
        await reader.close()
      }
    } catch (error) {
      // Other errors may quote the connection string.
      const safe = error instanceof PgReaderError || error instanceof MissingDsnError
      return { rows: [], error: safe ? error.message : 'Cannot connect to the factory database' }
    }
  }

  return async function collect() {
    const sample = await sampleMode(orca)
    const days = Math.round(positive(await setting('usageDays'), DEFAULT_DAYS))
    const known = await tickets(sample)
    const scanned = sample
      ? { entries: sampleEntries(Date.now()), failed: 0 }
      : await scan(
          usageAccounts(await setting('usageAccounts')),
          new Date().setHours(0, 0, 0, 0) - (days - 1) * 86_400_000
        )
    return {
      rollup: rollUp(scanned.entries, known.rows),
      failed: scanned.failed,
      ticketError: known.error,
      // Task type per ticket, for model routing advice.
      flows: Object.fromEntries(known.rows.filter((r) => r.flow).map((r) => [r.id, String(r.flow)])),
      sample,
      days,
      eurPerUsd: positive(await setting('eurPerUsd'), DEFAULT_EUR_PER_USD)
    }
  }
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof createUsage>} collect
 */
export function registerUsage(orca, collect) {
  orca.panels.handle('usage', async () => {
    const { rollup, eurPerUsd, flows: _flows, ...rest } = await collect()
    const rows = (group) =>
      group.slice(0, ROW_LIMIT).map((row) => ({ ...row, costEur: row.costUsd * eurPerUsd }))
    return {
      ...rest,
      eurPerUsd,
      byAccount: rows(rollup.byAccount),
      byTicket: rows(rollup.byTicket),
      byDay: rows(rollup.byDay)
    }
  })

  orca.panels.handle('usage-csv', async () => {
    const { rollup, eurPerUsd, sample } = await collect()
    return {
      name: sample ? 'quibo-usage-sample.csv' : 'quibo-usage.csv',
      csv: usageCsv(rollup, eurPerUsd)
    }
  })
}
