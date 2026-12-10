import { stat } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type {
  ProviderApiSpend,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageProviderKey } from '../../../shared/backend/backend-service-contract'
import { hostUsageCacheFile, invokeHostUsageAnalytics } from '../../usage/host-usage-analytics'

// One row per agent whose API-key reading can show today's spend from its local usage store.
const API_SPEND_SOURCES = {
  claude: { key: 'claudeUsage', cacheFile: 'orca-claude-usage.json' },
  codex: { key: 'codexUsage', cacheFile: 'orca-codex-usage.json' },
  muse: { key: 'museUsage', cacheFile: 'orca-muse-usage.json' }
} as const satisfies Partial<
  Record<ProviderRateLimits['provider'], { key: UsageProviderKey; cacheFile: string }>
>

export type ApiSpendProvider = keyof typeof API_SPEND_SOURCES
export const API_SPEND_PROVIDERS: readonly ApiSpendProvider[] = ['claude', 'codex', 'muse']

// A first scan after tracking is turned on can be slow; a later poll asks again.
const API_SPEND_READ_TIMEOUT_MS = 60_000

const inFlight = new Map<ApiSpendProvider, Promise<ProviderApiSpend | null | undefined>>()
// Cache-file mtime at the last "tracking off" answer; only turning tracking on or a scan rewrites it.
const trackingOffAt = new Map<ApiSpendProvider, number>()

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
 * Why the cache-file check: asking the store starts the desktop's usage process, so never ask while it is off.
 */
export function readApiSpend(
  provider: ApiSpendProvider
): Promise<ProviderApiSpend | null | undefined> {
  const existing = inFlight.get(provider)
  if (existing) {
    return existing
  }
  const read = readUncached(provider).finally(() => inFlight.delete(provider))
  inFlight.set(provider, read)
  return read
}

async function readUncached(
  provider: ApiSpendProvider
): Promise<ProviderApiSpend | null | undefined> {
  const { key, cacheFile } = API_SPEND_SOURCES[provider]
  const path = hostUsageCacheFile(cacheFile)
  const mtime = path
    ? await stat(path).then(
        (s) => s.mtimeMs,
        () => null
      )
    : null
  // No cache file: tracking was never turned on here.
  if (mtime === null || trackingOffAt.get(provider) === mtime) {
    return null
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), API_SPEND_READ_TIMEOUT_MS)
  })
  try {
    const answer = await Promise.race([
      invokeHostUsageAnalytics({ method: `${key}:getApiSpend` }).then(
        (value) => (value === null ? null : (apiSpendSchema.safeParse(value).data ?? undefined)),
        () => undefined
      ),
      timeout
    ])
    if (answer === null) {
      trackingOffAt.set(provider, mtime)
    } else {
      trackingOffAt.delete(provider)
    }
    return answer
  } finally {
    clearTimeout(timer)
  }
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
