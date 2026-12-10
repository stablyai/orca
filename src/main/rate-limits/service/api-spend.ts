import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type {
  ProviderApiSpend,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageProviderKey } from '../../../shared/backend/backend-service-contract'
import { invokeHostUsageAnalytics } from '../../usage/host-usage-analytics'

// One row per agent whose API-key reading can show today's spend from its local usage store.
const API_SPEND_SOURCES = {
  claude: 'claudeUsage',
  codex: 'codexUsage',
  muse: 'museUsage'
} as const satisfies Partial<Record<ProviderRateLimits['provider'], UsageProviderKey>>

export type ApiSpendProvider = keyof typeof API_SPEND_SOURCES

// A first scan after tracking is turned on can be slow; a later poll asks again.
const API_SPEND_READ_TIMEOUT_MS = 60_000

const inFlight = new Map<ApiSpendProvider, Promise<ProviderApiSpend | null>>()

export function isApiSpendProvider(
  provider: ProviderRateLimits['provider']
): provider is ApiSpendProvider {
  return Object.hasOwn(API_SPEND_SOURCES, provider)
}

/** Today's spend from this host's usage store; null when tracking is off or the read fails. */
export function readApiSpend(provider: ApiSpendProvider): Promise<ProviderApiSpend | null> {
  const existing = inFlight.get(provider)
  if (existing) {
    return existing
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), API_SPEND_READ_TIMEOUT_MS)
  })
  const read = Promise.race([
    invokeHostUsageAnalytics({ method: `${API_SPEND_SOURCES[provider]}:getApiSpend` }).then(
      toApiSpend,
      () => null
    ),
    timeout
  ]).finally(() => {
    clearTimeout(timer)
    inFlight.delete(provider)
  })
  inFlight.set(provider, read)
  return read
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

function toApiSpend(value: unknown): ProviderApiSpend | null {
  const parsed = apiSpendSchema.safeParse(value)
  return parsed.success ? parsed.data : null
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
