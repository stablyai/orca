import { open, stat } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type {
  ProviderApiSpend,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageProviderKey } from '../../../shared/backend/backend-service-contract'
import { hostUsageCacheFile, invokeHostUsageAnalytics } from '../../usage/host-usage-analytics'
import { formatLocalDay } from '../../usage/reporting/range-query/usage-calendar-range'

// One row per agent whose API-key reading can show today's spend from its local usage store.
const API_SPEND_SOURCES = {
  claude: { key: 'claudeUsage', cacheFile: 'orca-claude-usage.json' },
  codex: { key: 'codexUsage', cacheFile: 'orca-codex-usage.json' },
  'opencode-go': { key: 'openCodeUsage', cacheFile: 'orca-opencode-usage.json' }
} as const satisfies Partial<
  Record<ProviderRateLimits['provider'], { key: UsageProviderKey; cacheFile: string }>
>

export type ApiSpendProvider = keyof typeof API_SPEND_SOURCES
/** The rate-limit state slot each provider's reading lives in. */
export const API_SPEND_SLOTS = {
  claude: 'claude',
  codex: 'codex',
  'opencode-go': 'opencodeGo'
} as const satisfies Record<ApiSpendProvider, string>
export const API_SPEND_PROVIDERS: readonly ApiSpendProvider[] = ['claude', 'codex', 'opencode-go']

// A first scan after tracking is turned on can be slow; a later poll asks again.
const API_SPEND_READ_TIMEOUT_MS = 60_000
// Matches STALE_MS in usage-provider-store-lifecycle: within 5m of lastScanCompletedAt, refresh(false) is a no-op.
const API_SPEND_FRESH_MS = 5 * 60_000
const TAIL_BYTES = 4096

// Single-flight and caches keyed by (provider, cache path) so switching userData dirs cannot cross-pollinate.
const inFlight = new Map<string, Promise<ProviderApiSpend | null | undefined>>()
const trackingOffAt = new Map<string, { mtimeMs: number; size: number }>()
const cachedSpend = new Map<
  string,
  { mtimeMs: number; size: number; scanCompletedAt: number; spend: ProviderApiSpend }
>()

type SavedScanTail = {
  enabled: boolean | null
  lastScanCompletedAt: number | null
}

const apiSpendSchema = lazyZodSchema(() =>
  z.object({
    day: z.string().max(10),
    costUsd: z.number().finite().nonnegative().nullable(),
    partlyUnpriced: z.boolean(),
    tokens: z.number().finite().nonnegative(),
    pricesKnown: z.boolean()
  })
)

/**
 * Today's spend from this host's usage store: null when tracking is off, undefined when unknown.
 * Why the cache-file checks: asking the store starts the desktop's usage process, so never ask while it is off or fresh.
 */
export async function readApiSpend(
  provider: ApiSpendProvider
): Promise<ProviderApiSpend | null | undefined> {
  const { cacheFile } = API_SPEND_SOURCES[provider]
  const path = hostUsageCacheFile(cacheFile)
  if (!path) {
    return null
  }
  const cacheKey = `${provider}\0${path}`
  // No cache file means tracking was never turned on here; any other stat failure is unknown.
  const file = await stat(path).catch((error: NodeJS.ErrnoException) =>
    error.code === 'ENOENT' ? null : undefined
  )
  if (!file) {
    if (file === null) {
      trackingOffAt.delete(cacheKey)
      cachedSpend.delete(cacheKey)
    }
    return file
  }
  const trackingOff = trackingOffAt.get(cacheKey)
  if (trackingOff && trackingOff.mtimeMs === file.mtimeMs && trackingOff.size === file.size) {
    return null
  }
  const cached = cachedSpend.get(cacheKey)
  const now = Date.now()
  if (
    cached &&
    cached.mtimeMs === file.mtimeMs &&
    cached.size === file.size &&
    cached.spend.day === formatLocalDay(new Date(now)) &&
    now >= cached.scanCompletedAt &&
    now - cached.scanCompletedAt < API_SPEND_FRESH_MS
  ) {
    return cached.spend
  }
  const tail = await readSavedScanTail(path, file.size)
  if (tail.enabled === false) {
    trackingOffAt.set(cacheKey, { mtimeMs: file.mtimeMs, size: file.size })
    cachedSpend.delete(cacheKey)
    return null
  }
  let read = inFlight.get(cacheKey)
  if (!read) {
    read = askHost(provider, cacheKey, path, file.mtimeMs, file.size, tail).finally(() =>
      inFlight.delete(cacheKey)
    )
    inFlight.set(cacheKey, read)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), API_SPEND_READ_TIMEOUT_MS)
  })
  try {
    return await Promise.race([read, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function readSavedScanTail(path: string, size: number): Promise<SavedScanTail> {
  const length = Math.min(size, TAIL_BYTES)
  if (length <= 0) {
    return { enabled: null, lastScanCompletedAt: null }
  }
  try {
    const handle = await open(path, 'r')
    try {
      const { buffer, bytesRead } = await handle.read(
        Buffer.alloc(length),
        0,
        length,
        size - length
      )
      return parseScanStateTail(buffer.toString('utf8', 0, bytesRead))
    } finally {
      await handle.close()
    }
  } catch {
    return { enabled: null, lastScanCompletedAt: null }
  }
}

function parseScanStateTail(text: string): SavedScanTail {
  const key = text.lastIndexOf('"scanState"')
  if (key === -1) {
    return { enabled: null, lastScanCompletedAt: null }
  }
  const start = text.indexOf('{', key + '"scanState"'.length)
  if (start === -1) {
    return { enabled: null, lastScanCompletedAt: null }
  }
  let depth = 0
  let inString = false
  let escaped = false
  let end = -1
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        end = i
        break
      }
    }
  }
  if (end === -1) {
    return { enabled: null, lastScanCompletedAt: null }
  }
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { enabled: null, lastScanCompletedAt: null }
    }
    const enabled = Object.getOwnPropertyDescriptor(parsed, 'enabled')?.value
    const completed = Object.getOwnPropertyDescriptor(parsed, 'lastScanCompletedAt')?.value
    return {
      enabled: typeof enabled === 'boolean' ? enabled : null,
      lastScanCompletedAt:
        typeof completed === 'number' && Number.isFinite(completed) ? completed : null
    }
  } catch {
    return { enabled: null, lastScanCompletedAt: null }
  }
}

async function askHost(
  provider: ApiSpendProvider,
  cacheKey: string,
  path: string,
  mtimeMs: number,
  size: number,
  preTail: SavedScanTail
): Promise<ProviderApiSpend | null | undefined> {
  const answer = await invokeHostUsageAnalytics({
    method: `${API_SPEND_SOURCES[provider].key}:getApiSpend`
  }).then(
    (value) => (value === null ? null : (apiSpendSchema.safeParse(value).data ?? undefined)),
    () => undefined
  )
  if (answer === null) {
    cachedSpend.delete(cacheKey)
    const latest = await stat(path).catch(() => null)
    if (latest) {
      const latestTail =
        latest.mtimeMs === mtimeMs && latest.size === size
          ? preTail
          : await readSavedScanTail(path, latest.size)
      if (latestTail.enabled === false) {
        trackingOffAt.set(cacheKey, { mtimeMs: latest.mtimeMs, size: latest.size })
      }
    }
  } else if (answer) {
    trackingOffAt.delete(cacheKey)
    const latest = await stat(path).catch(() => null)
    // Only pin when the on-disk file stayed identical across the RPC, preventing any concurrent-refresh TOCTOU.
    if (
      latest &&
      latest.mtimeMs === mtimeMs &&
      latest.size === size &&
      preTail.enabled === true &&
      preTail.lastScanCompletedAt !== null
    ) {
      cachedSpend.set(cacheKey, {
        mtimeMs,
        size,
        scanCompletedAt: preTail.lastScanCompletedAt,
        spend: answer
      })
    }
  }
  return answer
}

export function isSameApiSpend(
  a: ProviderApiSpend | null | undefined,
  b: ProviderApiSpend | null | undefined
): boolean {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.day === b.day &&
      a.costUsd === b.costUsd &&
      a.partlyUnpriced === b.partlyUnpriced &&
      a.tokens === b.tokens &&
      a.pricesKnown === b.pricesKnown)
  )
}
