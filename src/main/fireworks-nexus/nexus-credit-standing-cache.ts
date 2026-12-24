import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'

const CREDIT_STANDING_MAX_BYTES = 64 * 1024
const MINTED_KEY_MAX_BYTES = 64 * 1024
const CREDIT_STANDING_FILE_RE = /^credit-standing(?:-[0-9a-f]{16})?\.json$/
const FULL_FINGERPRINT_RE = /^[0-9a-f]{64}$/

const CreditStandingCacheSchema = lazyZodSchema(() =>
  z.object({
    fetchedAt: z.number(),
    status: z.enum(['ok', 'none']),
    monthlyUsedPercent: z.number().nullable().optional(),
    sessionUsedPercent: z.number().nullable().optional()
  })
)

const MintedKeySchema = lazyZodSchema(() =>
  z.object({
    keyFingerprint: z.string().optional()
  })
)

type CacheRecord = z.infer<typeof CreditStandingCacheSchema>

export type FireworksNexusPlanUsage =
  | {
      kind: 'ok'
      monthlyUsedPercent: number | null
      sessionUsedPercent: number | null
      fetchedAt: number
    }
  | { kind: 'none' }
  | { kind: 'missing' }

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function toPlanUsage(record: CacheRecord): FireworksNexusPlanUsage {
  if (record.status === 'none') {
    return { kind: 'none' }
  }
  return {
    kind: 'ok',
    monthlyUsedPercent: finiteOrNull(record.monthlyUsedPercent),
    sessionUsedPercent: finiteOrNull(record.sessionUsedPercent),
    fetchedAt: record.fetchedAt
  }
}

async function readCacheFile(path: string, signal?: AbortSignal): Promise<CacheRecord | null> {
  try {
    const file = await readNodeFileWithinLimit(path, CREDIT_STANDING_MAX_BYTES, {
      regularFileOnly: true,
      signal
    })
    const parsed = CreditStandingCacheSchema.safeParse(JSON.parse(file.buffer.toString('utf8')))
    return parsed.success && Number.isFinite(parsed.data.fetchedAt) ? parsed.data : null
  } catch {
    return null
  }
}

// Nexus scopes its cache file by the current key's sha256 fingerprint; bind readings to it when known.
async function readCurrentKeyScope(homeDir: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const file = await readNodeFileWithinLimit(
      join(homeDir, '.nexus', 'minted-key.json'),
      MINTED_KEY_MAX_BYTES,
      { regularFileOnly: true, signal }
    )
    const parsed = MintedKeySchema.safeParse(JSON.parse(file.buffer.toString('utf8')))
    const fingerprint = parsed.success ? parsed.data.keyFingerprint : undefined
    return fingerprint && FULL_FINGERPRINT_RE.test(fingerprint) ? fingerprint.slice(0, 16) : null
  } catch {
    return null
  }
}

/**
 * Nexus writes sanitized plan-usage percentages (no keys or PII) here after `nexus status`.
 * Prefer the current key's fingerprinted file; otherwise pick the newest usable reading across files.
 */
export async function readNexusCreditStandingCache(
  homeDir: string,
  signal?: AbortSignal
): Promise<FireworksNexusPlanUsage> {
  const dir = join(homeDir, '.nexus', 'statusline-refresh')
  const scope = await readCurrentKeyScope(homeDir, signal)
  if (scope !== null) {
    const record = await readCacheFile(join(dir, `credit-standing-${scope}.json`), signal)
    return record ? toPlanUsage(record) : { kind: 'missing' }
  }
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return { kind: 'missing' }
  }
  let newestOk: CacheRecord | null = null
  let newestNoneAt = Number.NEGATIVE_INFINITY
  for (const name of names.filter((entry) => CREDIT_STANDING_FILE_RE.test(entry))) {
    const record = await readCacheFile(join(dir, name), signal)
    if (!record) {
      continue
    }
    if (record.status === 'none') {
      newestNoneAt = Math.max(newestNoneAt, record.fetchedAt)
      continue
    }
    if (!newestOk || record.fetchedAt > newestOk.fetchedAt) {
      newestOk = record
    }
  }
  if (newestOk && newestOk.fetchedAt >= newestNoneAt) {
    return toPlanUsage(newestOk)
  }
  return newestNoneAt > Number.NEGATIVE_INFINITY ? { kind: 'none' } : { kind: 'missing' }
}
