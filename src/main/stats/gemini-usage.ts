import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import { setImmediate } from 'node:timers/promises'
import type {
  GeminiUsageSnapshot,
  GeminiUsageSource,
  GeminiUsageTotals
} from '../../shared/agent-usage/analytics/gemini-usage-types'
import { protoBytes, protoNumber, readProto } from './gemini-usage-proto'

type Usage = {
  id: string
  timestamp: number
  model: number
  input: number
  output: number
  cached: number
  reasoning: number
}

type DatabaseUsage = { usage: Usage[]; incomplete: boolean }

function emptyTotals(): GeminiUsageTotals {
  return {
    input: 0,
    cached: 0,
    output: 0,
    reasoning: 0,
    total: 0,
    requests: 0,
    costUsd: 0,
    unpricedRequests: 0
  }
}

const models = new Map([
  [1525, 'Gemini 4 Hydrogen'],
  [1530, 'Gemini 4 Hydrogen'],
  [1531, 'Gemini 4 Hydrogen'],
  [1532, 'Gemini 4 Neon'],
  [1533, 'Gemini 4 Neon'],
  [1537, 'Gemini 4 Neon'],
  [1667, 'Gemini 4 Carbon'],
  [1669, 'Gemini 4 Hydrogen']
])

function estimateCost(model: string, usage: Usage): number | null {
  // Google Cloud Standard Global token rates, USD per million.
  let inputRate
  if (model === 'Gemini 4 Neon') {
    inputRate = 3
  } else if (model === 'Gemini 4 Hydrogen') {
    inputRate = 1.5
  } else if (model === 'Gemini 4 Carbon') {
    inputRate = usage.timestamp < Date.UTC(2026, 11, 1) ? 2 : 4
  } else {
    return null
  }
  return (inputRate * (usage.input + usage.cached * 0.05 + usage.output * 5)) / 1_000_000
}

function addUsage(total: GeminiUsageTotals, usage: Usage, estimate: number | null): void {
  total.input += usage.input
  total.cached += usage.cached
  total.output += usage.output
  total.reasoning += usage.reasoning
  total.total += usage.input + usage.cached + usage.output
  total.requests++
  total.costUsd += estimate ?? 0
  total.unpricedRequests += Number(estimate === null)
}

function decodeStep(metadata: Uint8Array, session: string, index: number): Usage[] {
  // Step metadata #1 is the timestamp and #9 holds ModelUsageStats messages.
  const step = readProto(metadata)
  const time = protoBytes(step, 1)
  const timestamp = time ? protoNumber(readProto(time), 1) * 1_000 : 0
  return (step.get(9) ?? []).flatMap((bytes, position) => {
    if (!(bytes instanceof Uint8Array) || !timestamp) {
      return []
    }
    const stats = readProto(bytes)
    if (protoNumber(stats, 6) !== 24) {
      return []
    }
    if (!Number.isFinite(new Date(timestamp).getTime())) {
      throw new RangeError('Invalid Gemini usage timestamp')
    }
    const responseId = protoBytes(stats, 11)
    const input = protoNumber(stats, 2) + protoNumber(stats, 4)
    const output = protoNumber(stats, 3)
    const cached = protoNumber(stats, 5)
    if (input + output + cached === 0) {
      return []
    }
    return [
      {
        id: responseId?.length
          ? Buffer.from(responseId).toString('hex')
          : `${session}:${index}:${position}`,
        timestamp,
        model: protoNumber(stats, 1),
        input,
        output,
        cached,
        reasoning: protoNumber(stats, 9)
      }
    ]
  })
}

function readDatabase(path: string): DatabaseUsage {
  const db = new SyncDatabase(path, { readonly: true, timeout: 50 })
  try {
    const usage: Usage[] = []
    let incomplete = false
    for (const row of db
      .prepare('SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx')
      .iterate()) {
      if (typeof row.idx !== 'number' || !(row.metadata instanceof Uint8Array)) {
        incomplete = true
        continue
      }
      try {
        usage.push(...decodeStep(row.metadata, basename(path), row.idx))
      } catch {
        incomplete = true
      }
    }
    return { usage, incomplete }
  } finally {
    db.close()
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

async function directoryEntries(path: string) {
  try {
    return await readdir(path, { withFileTypes: true })
  } catch (error) {
    if (!isMissing(error)) {
      throw error
    }
    return []
  }
}

async function fileStamp(path: string): Promise<string> {
  try {
    const value = await stat(path, { bigint: true })
    return `${value.ino}:${value.size}:${value.mtimeNs}`
  } catch (error) {
    if (!isMissing(error)) {
      throw error
    }
    return ''
  }
}

function getTotals<K>(map: Map<K, GeminiUsageTotals>, key: K): GeminiUsageTotals {
  const current = map.get(key)
  if (current) {
    return current
  }
  const totals = emptyTotals()
  map.set(key, totals)
  return totals
}

export function createGeminiUsageReader(dataDirectory: string, home = homedir()) {
  const cached = new Map<string, DatabaseUsage & { stamp: string }>()
  let inFlight: Promise<GeminiUsageSnapshot> | undefined

  async function scan(): Promise<GeminiUsageSnapshot> {
    const root = join(dataDirectory, 'agy-sessions')
    const slots = (await directoryEntries(root)).filter((entry) => entry.isDirectory())
    const bases: [GeminiUsageSource, string][] = [
      ...slots.map((slot): [GeminiUsageSource, string] => ['orca', join(root, slot.name)]),
      ['cli', join(home, '.gemini', 'antigravity-cli')],
      ['desktop', join(home, '.gemini', 'antigravity')]
    ]
    const totals = emptyTotals()
    const daily = new Map<string, GeminiUsageTotals>()
    const byModel = new Map<string, GeminiUsageTotals>()
    const sources = new Map<GeminiUsageSource, GeminiUsageTotals>()
    const seen = new Set<string>()
    const discovered = new Set<string>()
    const formatDay = new Intl.DateTimeFormat('sv-SE')
    let incompleteDatabases = 0

    for (const [source, base] of bases) {
      const directory = join(base, 'conversations')
      const entries = await directoryEntries(directory)
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.db')) {
          continue
        }
        const path = join(directory, entry.name)
        discovered.add(path)
        let result = cached.get(path)
        try {
          const files = [path, `${path}-wal`]
          const stamp = (await Promise.all(files.map(fileStamp))).join('|')
          if (result?.stamp !== stamp) {
            await setImmediate()
            result = { ...readDatabase(path), stamp }
            cached.set(path, result)
          }
        } catch {
          incompleteDatabases++
        }
        if (result?.incomplete) {
          incompleteDatabases++
        }
        for (const usage of result?.usage ?? []) {
          if (seen.has(usage.id)) {
            continue
          }
          seen.add(usage.id)
          const model = models.get(usage.model) ?? `Gemini (${usage.model})`
          const cost = estimateCost(model, usage)
          addUsage(totals, usage, cost)
          addUsage(getTotals(daily, formatDay.format(usage.timestamp)), usage, cost)
          addUsage(getTotals(byModel, model), usage, cost)
          addUsage(getTotals(sources, source), usage, cost)
        }
      }
    }
    for (const path of cached.keys()) {
      if (!discovered.has(path)) {
        cached.delete(path)
      }
    }
    return {
      scannedAt: Date.now(),
      incompleteDatabases,
      totals,
      daily: [...daily]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([day, value]) => ({ day, ...value })),
      models: [...byModel]
        .map(([model, value]) => ({ model, ...value }))
        .sort((a, b) => b.total - a.total),
      sources: [...sources]
        .map(([source, value]) => ({ source, ...value }))
        .sort((a, b) => b.total - a.total)
    }
  }

  return () => {
    inFlight ??= scan().finally(() => {
      inFlight = undefined
    })
    return inFlight
  }
}
