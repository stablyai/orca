import { closeSync, existsSync, fstatSync, openSync, readSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Per-turn usage CodeBuddy records only in its on-disk session transcript. */
export type CodebuddyTurnUsage = {
  credit: number
  originalCredit?: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  quotaPercent?: number
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Parse the last assistant message's providerData.rawUsage from transcript text. */
export function parseCodebuddyTurnUsage(text: string): CodebuddyTurnUsage | undefined {
  let found: CodebuddyTurnUsage | undefined
  for (const line of text.split('\n')) {
    if (!line.includes('"assistant"') || !line.includes('rawUsage')) {
      continue
    }
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    const parsed = asRecord(record)
    if (parsed?.role !== 'assistant') {
      continue
    }
    const raw = asRecord(asRecord(parsed.providerData)?.rawUsage)
    if (!raw) {
      continue
    }
    const credit = finiteNumber(raw.credit)
    const promptTokens = finiteNumber(raw.prompt_tokens)
    const completionTokens = finiteNumber(raw.completion_tokens)
    const totalTokens = finiteNumber(raw.total_tokens)
    if (credit === undefined || promptTokens === undefined || completionTokens === undefined) {
      continue
    }
    const originalCredit = finiteNumber(raw.original_credit)
    const quotaPercent = finiteNumber(asRecord(raw.quota)?.percent)
    found = {
      credit,
      ...(originalCredit !== undefined ? { originalCredit } : {}),
      promptTokens,
      completionTokens,
      totalTokens: totalTokens ?? promptTokens + completionTokens,
      ...(quotaPercent !== undefined ? { quotaPercent } : {})
    }
  }
  return found
}

const TAIL_BYTES = 256 * 1024

function readTail(path: string): string | undefined {
  try {
    const fd = openSync(path, 'r')
    try {
      const size = fstatSync(fd).size
      const length = Math.min(size, TAIL_BYTES)
      const buffer = Buffer.alloc(length)
      readSync(fd, buffer, 0, length, size - length)
      return buffer.toString('utf8')
    } finally {
      closeSync(fd)
    }
  } catch {
    return undefined
  }
}

function codebuddyProjectsDir(): string {
  const configDir = process.env.CODEBUDDY_CONFIG_DIR?.trim() || join(homedir(), '.codebuddy')
  return join(configDir, 'projects')
}

/** Find `<providerSessionId>.jsonl` under ~/.codebuddy/projects and read its last turn usage. */
export function readCodebuddyTurnUsage(providerSessionId: string): CodebuddyTurnUsage | undefined {
  if (!/^[0-9a-f-]{36}$/i.test(providerSessionId)) {
    return undefined
  }
  let buckets: string[]
  try {
    buckets = readdirSync(codebuddyProjectsDir())
  } catch {
    return undefined
  }
  for (const bucket of buckets) {
    const path = join(codebuddyProjectsDir(), bucket, `${providerSessionId}.jsonl`)
    if (!existsSync(path)) {
      continue
    }
    const tail = readTail(path)
    const usage = tail ? parseCodebuddyTurnUsage(tail) : undefined
    if (usage) {
      return usage
    }
  }
  return undefined
}
