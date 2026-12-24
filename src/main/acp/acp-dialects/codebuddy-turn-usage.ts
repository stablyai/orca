import { open, readdir, type FileHandle } from 'node:fs/promises'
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

export type CodebuddyTurnUsageReadOptions = {
  /** Host clock start of the turn; older records cannot belong to it. */
  since: number
  /** Aborts an abandoned read on timeout or teardown. */
  signal?: AbortSignal
}

/** On-disk per-turn billing hook for dialects that record usage in a session transcript. */
export type AcpTurnUsageHook = {
  turnUsage?(
    providerSessionId: string,
    launchEnv?: Readonly<Record<string, string>>,
    options?: CodebuddyTurnUsageReadOptions
  ): Promise<CodebuddyTurnUsage | undefined>
}

export type AcpTurnUsageEnding = { turnUsage?: CodebuddyTurnUsage }

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonNegativeNumber(value: unknown): number | undefined {
  const number = finiteNumber(value)
  return number !== undefined && number >= 0 ? number : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: typeof object excludes null and arrays.
  return value as Record<string, unknown>
}

function timestampMs(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  const number = finiteNumber(value)
  if (number === undefined || number <= 0) {
    return undefined
  }
  return number > 1_000_000_000_000 ? number : number * 1000
}

function journalSafe(usage: CodebuddyTurnUsage): CodebuddyTurnUsage | undefined {
  const { credit, originalCredit, promptTokens, completionTokens, totalTokens, quotaPercent } =
    usage
  const valid =
    Number.isFinite(credit) &&
    (originalCredit === undefined || Number.isFinite(originalCredit)) &&
    nonNegativeNumber(promptTokens) !== undefined &&
    nonNegativeNumber(completionTokens) !== undefined &&
    nonNegativeNumber(totalTokens) !== undefined &&
    (quotaPercent === undefined || Number.isFinite(quotaPercent))
  return valid ? usage : undefined
}

/** Parse the last assistant message's providerData.rawUsage from transcript text. */
export function parseCodebuddyTurnUsage(
  text: string,
  since: number
): CodebuddyTurnUsage | undefined {
  if (!Number.isFinite(since)) {
    return undefined
  }
  const lines = text.split('\n')
  let end = lines.length - 1
  while (end >= 0 && lines[end].trim() === '') {
    end -= 1
  }
  for (let index = end; index >= 0; index--) {
    const line = lines[index]
    if (!line.includes('"assistant"') && index !== end) {
      continue
    }
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      // An incomplete terminal record cannot prove the last assistant message; never fall back.
      if (index === end) {
        return undefined
      }
      continue
    }
    const parsed = asRecord(record)
    if (parsed?.role !== 'assistant') {
      continue
    }
    // Without a timestamp at or after this turn's start, the record may belong to an earlier turn.
    const timestamp = timestampMs(parsed.timestamp)
    if (timestamp === undefined || timestamp < since) {
      return undefined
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
    return journalSafe({
      credit,
      ...(originalCredit !== undefined ? { originalCredit } : {}),
      promptTokens,
      completionTokens,
      totalTokens,
      ...(quotaPercent !== undefined ? { quotaPercent } : {})
    })
  }
  return undefined
}

const TAIL_BYTES = 256 * 1024

async function readTail(path: string, signal?: AbortSignal): Promise<string | undefined> {
  if (signal?.aborted) {
    return undefined
  }
  let handle: FileHandle | undefined
  try {
    handle = await open(path, 'r')
    if (signal?.aborted) {
      return undefined
    }
    const { size } = await handle.stat()
    if (signal?.aborted) {
      return undefined
    }
    const length = Math.min(size, TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, size - length)
    if (signal?.aborted) {
      return undefined
    }
    return buffer.toString('utf8', 0, bytesRead)
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => undefined)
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
export async function readCodebuddyTurnUsage(
  providerSessionId: string,
  launchEnv?: Readonly<Record<string, string>>,
  options?: CodebuddyTurnUsageReadOptions
): Promise<CodebuddyTurnUsage | undefined> {
  const since = options?.since
  const signal = options?.signal
  if (
    since === undefined ||
    !Number.isFinite(since) ||
    signal?.aborted ||
    !/^[0-9a-f-]{36}$/i.test(providerSessionId)
  ) {
    return undefined
  }
  const projectsDir = codebuddyProjectsDir(launchEnv)
  let buckets: string[]
  try {
    buckets = await readdir(projectsDir)
  } catch {
    return undefined
  }
  for (const bucket of buckets) {
    if (signal?.aborted) {
      return undefined
    }
    const path = join(projectsDir, bucket, `${providerSessionId}.jsonl`)
    const tail = await readTail(path, signal)
    if (signal?.aborted) {
      return undefined
    }
    const usage = tail ? parseCodebuddyTurnUsage(tail, since) : undefined
    if (usage) {
      return usage
    }
  }
  return undefined
}
