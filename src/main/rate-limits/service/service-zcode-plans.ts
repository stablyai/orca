import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  resolveUsageCredentials,
  ZCODE_PLAN_CREDENTIAL_SOURCE
} from '../providers/zcode/zcode-usage-credentials'
import type {
  ProviderRateLimits,
  ZcodePlanUsage
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  ZCODE_PLAN_SITE_BASE_URLS,
  type ZcodePlanSite
} from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'

export type ZcodePlanListEntry = {
  id: string
  label: string
  site: ZcodePlanSite
  apiKey: string | null
  error: string | null
}

export type ZcodePlanListResolver = () => Promise<ZcodePlanListEntry[]>

type FetchPlan = (
  credential: { apiKey: string; baseUrl: string },
  signal: AbortSignal
) => Promise<ProviderRateLimits>

type PublishedPlanMeta = Pick<ZcodePlanListEntry, 'id' | 'label' | 'site'>

function planError(error: string): ProviderRateLimits {
  return {
    provider: 'zcode',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error,
    status: 'error'
  }
}

async function defaultFetchPlan(
  credential: { apiKey: string; baseUrl: string },
  signal: AbortSignal
): Promise<ProviderRateLimits> {
  const { fetchSavedZcodePlan } = await import('../providers/zcode/zcode-usage-fetcher')
  return fetchSavedZcodePlan(credential, signal)
}

function sameEntries(a: readonly PublishedPlanMeta[], b: readonly PublishedPlanMeta[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, index) =>
        entry.id === b[index]?.id &&
        entry.label === b[index]?.label &&
        entry.site === b[index]?.site
    )
  )
}

/** Reads every saved plan after the primary; the primary keeps the service's `zcode` slot. */
export class ZcodeAdditionalPlans {
  resolver: ZcodePlanListResolver | null = null

  primaryChanged(reading: ProviderRateLimits | null): void {
    if (reading === providerDisabledUsageSnapshot('zcode')) {
      this.invalidate()
    } else if (reading && reading.status !== 'fetching') {
      void this.sync(this.resolver)
    }
  }

  private primaryProvenance?: string
  private entries: PublishedPlanMeta[] = []
  private readings = new Map<string, ProviderRateLimits>()
  private inFlight: { controller: AbortController; promise: Promise<void> } | null = null
  private generation = 0

  constructor(
    private readonly onChange: () => void,
    private readonly fetchPlan: FetchPlan = defaultFetchPlan
  ) {}

  /** Drops cached readings so a removed or re-keyed plan never shows old quota. */
  invalidate(): void {
    this.generation += 1
    this.inFlight?.controller.abort()
    this.inFlight = null
    this.entries = []
    this.readings.clear()
  }

  waitForIdle(): Promise<void> {
    return this.inFlight?.promise ?? Promise.resolve()
  }

  sync(resolver: ZcodePlanListResolver | null): Promise<void> {
    if (!resolver) {
      return Promise.resolve()
    }
    this.inFlight?.controller.abort()
    const generation = this.generation
    const controller = new AbortController()
    const promise = this.runSync(resolver, generation, controller).finally(() => {
      if (this.inFlight?.controller === controller) {
        this.inFlight = null
      }
    })
    this.inFlight = { controller, promise }
    return promise
  }

  private async runSync(
    resolver: ZcodePlanListResolver,
    generation: number,
    controller: AbortController
  ): Promise<void> {
    const plans = await resolver().catch(() => [])
    if (generation !== this.generation || controller.signal.aborted) {
      return
    }
    const primary = plans[0]
    this.primaryProvenance = primary?.apiKey
      ? resolveUsageCredentials(
          primary.apiKey,
          ZCODE_PLAN_SITE_BASE_URLS[primary.site],
          ZCODE_PLAN_CREDENTIAL_SOURCE
        )?.authProvenance
      : undefined
    const nextEntries = plans.map(({ id, label, site }) => ({ id, label, site }))
    const entriesChanged = !sameEntries(this.entries, nextEntries)
    this.entries = nextEntries
    const extras = plans.slice(1)
    const results = await Promise.all(
      extras.map(async (plan) => {
        if (!plan.apiKey) {
          return [plan.id, planError(plan.error ?? 'GLM Coding Plan API key is missing')] as const
        }
        try {
          const reading = await this.fetchPlan(
            { apiKey: plan.apiKey, baseUrl: ZCODE_PLAN_SITE_BASE_URLS[plan.site] },
            controller.signal
          )
          return [plan.id, reading] as const
        } catch (error) {
          return [
            plan.id,
            planError(error instanceof Error ? error.message : 'Unknown error')
          ] as const
        }
      })
    )
    if (generation !== this.generation || controller.signal.aborted) {
      return
    }
    const kept = new Set(this.entries.map((entry) => entry.id))
    let pruned = false
    for (const id of this.readings.keys()) {
      if (!kept.has(id)) {
        this.readings.delete(id)
        pruned = true
      }
    }
    for (const [id, reading] of results) {
      const previous = this.readings.get(id)
      // Keep the last good windows visible when a later read fails, dropping elapsed windows.
      this.readings.set(
        id,
        reading.status === 'error' && previous?.status === 'ok'
          ? { ...withoutResetWindows(previous, Date.now()), error: reading.error }
          : reading
      )
    }
    if (entriesChanged || pruned || results.length > 0) {
      this.onChange()
    }
  }

  publish(primary: ProviderRateLimits | null): ZcodePlanUsage[] | undefined {
    if (this.entries.length === 0) {
      return undefined
    }
    return this.entries.map((entry, index) => ({
      planId: entry.id,
      label: entry.label,
      site: entry.site,
      rateLimits:
        index === 0
          ? this.primaryProvenance &&
            primary?.usageMetadata?.authProvenance === this.primaryProvenance
            ? primary
            : null
          : (this.readings.get(entry.id) ?? null)
    }))
  }
}
