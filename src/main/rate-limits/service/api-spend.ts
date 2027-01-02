import { open, stat } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  ProviderApiSpend,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageProviderKey } from '#shared/backend/backend-service-contract'
import { hostUsageCacheFile, invokeHostUsageAnalytics } from '../../usage/host-usage-analytics'

// One row per agent whose API-key reading can show today's spend from its local usage store.
const API_SPEND_SOURCES = {
  claude: { key: 'claudeUsage', cacheFile: 'orca-claude-usage.json' },
  codex: { key: 'codexUsage', cacheFile: 'orca-codex-usage.json' },
  'opencode-go': { key: 'openCodeUsage', cacheFile: 'orca-opencode-usage.json' },
  muse: { key: 'museUsage', cacheFile: 'orca-muse-usage.json' },
  pi: { key: 'piUsage', cacheFile: 'orca-pi-usage.json' }
} as const satisfies Partial<
  Record<ProviderRateLimits['provider'], { key: UsageProviderKey; cacheFile: string }>
>

export type ApiSpendProvider = keyof typeof API_SPEND_SOURCES
/** The rate-limit state slot each provider's reading lives in. */
export const API_SPEND_SLOTS = {
  claude: 'claude',
  codex: 'codex',
  'opencode-go': 'opencodeGo',
  muse: 'muse',
  pi: 'pi'
} as const satisfies Record<ApiSpendProvider, string>
export const API_SPEND_PROVIDERS: readonly ApiSpendProvider[] = [
  'claude',
  'codex',
  'opencode-go',
  'muse',
  'pi'
]

// A first scan after tracking is turned on can be slow; a later poll asks again.
const API_SPEND_READ_TIMEOUT_MS = 60_000

// The host request stays single-flight until it settles, even after a caller stops waiting.
const inFlight = new Map<ApiSpendProvider, Promise<ProviderApiSpend | null | undefined>>()
// Cache-file mtime at the last "tracking off" answer; turning tracking on or a scan rewrites the file.
const trackingOffAt = new Map<ApiSpendProvider, number>()
// The scan state is the report's last key, so its tail says whether tracking is on.
const TRACKING_OFF_TAIL = /"scanState":\{"enabled":false[,}]/
const TAIL_BYTES = 4096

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
 * Why the cache-file checks: asking the store starts the desktop's usage process, so never ask while it is off.
 */
export async function readApiSpend(
  provider: ApiSpendProvider
): Promise<ProviderApiSpend | null | undefined> {
  const { cacheFile } = API_SPEND_SOURCES[provider]
  const path = hostUsageCacheFile(cacheFile)
  if (!path) {
    return null
  }
  // No cache file means tracking was never turned on here; any other stat failure is unknown.
  const file = await stat(path).catch((error: NodeJS.ErrnoException) =>
    error.code === 'ENOENT' ? null : undefined
  )
  if (!file) {
    return file
  }
  if (trackingOffAt.get(provider) === file.mtimeMs) {
    return null
  }
  if (await savedTrackingOff(path, file.size)) {
    trackingOffAt.set(provider, file.mtimeMs)
    return null
  }
  let read = inFlight.get(provider)
  if (!read) {
    read = askHost(provider, file.mtimeMs).finally(() => inFlight.delete(provider))
    inFlight.set(provider, read)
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

async function savedTrackingOff(path: string, size: number): Promise<boolean> {
  const length = Math.min(size, TAIL_BYTES)
  try {
    const handle = await open(path, 'r')
    try {
      const { buffer, bytesRead } = await handle.read(
        Buffer.alloc(length),
        0,
        length,
        size - length
      )
      return TRACKING_OFF_TAIL.test(buffer.toString('utf8', 0, bytesRead))
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
}

async function askHost(
  provider: ApiSpendProvider,
  mtimeMs: number
): Promise<ProviderApiSpend | null | undefined> {
  const answer = await invokeHostUsageAnalytics({
    method: `${API_SPEND_SOURCES[provider].key}:getApiSpend`
  }).then(
    (value) => (value === null ? null : (apiSpendSchema.safeParse(value).data ?? undefined)),
    () => undefined
  )
  if (answer === null) {
    trackingOffAt.set(provider, mtimeMs)
  } else if (answer) {
    trackingOffAt.delete(provider)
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
