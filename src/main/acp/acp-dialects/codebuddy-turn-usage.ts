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

function nonNegativeNumber(value: unknown): number | undefined {
  const number = finiteNumber(value)
  return number !== undefined && number >= 0 ? number : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Parse the last assistant message's providerData.rawUsage from transcript text. */
export function parseCodebuddyTurnUsage(text: string): CodebuddyTurnUsage | undefined {
  const lines = text.split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]
    if (!line.includes('"assistant"')) {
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
    // The last assistant message owns this turn's billing; never borrow an earlier message's.
    const raw = asRecord(asRecord(parsed.providerData)?.rawUsage)
    if (!raw) {
      return undefined
    }
    const credit = finiteNumber(raw.credit)
    const promptTokens = nonNegativeNumber(raw.prompt_tokens)
    const completionTokens = nonNegativeNumber(raw.completion_tokens)
    const totalTokens =
      raw.total_tokens === undefined
        ? promptTokens !== undefined && completionTokens !== undefined
          ? promptTokens + completionTokens
          : undefined
        : nonNegativeNumber(raw.total_tokens)
    if (
      credit === undefined ||
      promptTokens === undefined ||
      completionTokens === undefined ||
      totalTokens === undefined
    ) {
      return undefined
    }
    const originalCredit = finiteNumber(raw.original_credit)
    const quotaPercent = finiteNumber(asRecord(raw.quota)?.percent)
    return {
      credit,
      ...(originalCredit !== undefined ? { originalCredit } : {}),
      promptTokens,
      completionTokens,
      totalTokens,
      ...(quotaPercent !== undefined ? { quotaPercent } : {})
    }
  }
  return undefined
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

function codebuddyProjectsDir(launchEnv?: Readonly<Record<string, string>>): string {
  const configDir =
    launchEnv !== undefined
      ? launchEnv.CODEBUDDY_CONFIG_DIR?.trim() || join(homedir(), '.codebuddy')
      : process.env.CODEBUDDY_CONFIG_DIR?.trim() || join(homedir(), '.codebuddy')
  return join(configDir, 'projects')
}

/** Find `<providerSessionId>.jsonl` under the CodeBuddy projects directory and read its last turn usage. */
export function readCodebuddyTurnUsage(
  providerSessionId: string,
  launchEnv?: Readonly<Record<string, string>>
): CodebuddyTurnUsage | undefined {
  if (!/^[0-9a-f-]{36}$/i.test(providerSessionId)) {
    return undefined
  }
  const projectsDir = codebuddyProjectsDir(launchEnv)
  let buckets: string[]
  try {
    buckets = readdirSync(projectsDir)
  } catch {
    return undefined
  }
  for (const bucket of buckets) {
    const path = join(projectsDir, bucket, `${providerSessionId}.jsonl`)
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
