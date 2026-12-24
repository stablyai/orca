import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'

const CREDIT_STANDING_MAX_BYTES = 64 * 1024
const CREDIT_STANDING_FILE_RE = /^credit-standing(?:-[0-9a-f]{16})?\.json$/

const CreditStandingCacheSchema = lazyZodSchema(() =>
  z.object({
    fetchedAt: z.number(),
    status: z.enum(['ok', 'none']),
    monthlyUsedPercent: z.number().nullable().optional(),
    sessionUsedPercent: z.number().nullable().optional()
  })
)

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

/**
 * Nexus writes sanitized plan-usage percentages (no keys or PII) here after `nexus status`.
 * Files are keyed by key fingerprint, so read the newest usable one.
 */
export async function readNexusCreditStandingCache(
  homeDir: string
): Promise<FireworksNexusPlanUsage> {
  const dir = join(homeDir, '.nexus', 'statusline-refresh')
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return { kind: 'missing' }
  }
  let newest: {
    fetchedAt: number
    monthlyUsedPercent: number | null
    sessionUsedPercent: number | null
  } | null = null
  let sawNone = false
  for (const name of names.filter((entry) => CREDIT_STANDING_FILE_RE.test(entry)).slice(0, 16)) {
    try {
      const file = await readNodeFileWithinLimit(join(dir, name), CREDIT_STANDING_MAX_BYTES, {
        regularFileOnly: true
      })
      const parsed = CreditStandingCacheSchema.safeParse(JSON.parse(file.buffer.toString('utf8')))
      if (!parsed.success || !Number.isFinite(parsed.data.fetchedAt)) {
        continue
      }
      if (parsed.data.status === 'none') {
        sawNone = true
        continue
      }
      if (newest && parsed.data.fetchedAt <= newest.fetchedAt) {
        continue
      }
      newest = {
        fetchedAt: parsed.data.fetchedAt,
        monthlyUsedPercent: finiteOrNull(parsed.data.monthlyUsedPercent),
        sessionUsedPercent: finiteOrNull(parsed.data.sessionUsedPercent)
      }
    } catch {
      // Unreadable or replaced cache files are skipped; the next status refresh rewrites them.
    }
  }
  if (newest) {
    return { kind: 'ok', ...newest }
  }
  return sawNone ? { kind: 'none' } : { kind: 'missing' }
}
