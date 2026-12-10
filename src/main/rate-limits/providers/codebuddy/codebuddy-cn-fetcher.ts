import { z } from 'zod'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { readFetchResponseJsonWithinLimit } from '../../../../shared/network/fetch-response-body'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { getMainHttpClient } from '../../../network/http-client'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { readCodeBuddyCnSession } from './codebuddy-cn-session'

const PAGE_SIZE = 100
const BILLING_URL = 'https://www.codebuddy.cn/v2/billing/meter/get-user-resource'
const billingTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  dateStyle: 'short',
  timeStyle: 'medium'
})
const PageSchema = lazyZodSchema(() =>
  z.object({
    code: z.union([z.literal(0), z.literal(200), z.literal('0'), z.literal('200')]),
    data: z.object({
      Response: z.object({
        Data: z.object({
          Accounts: z.array(z.record(z.string(), z.unknown())).max(PAGE_SIZE),
          TotalCount: z.unknown().optional()
        })
      })
    })
  })
)

function numberField(...fields: unknown[]): number | null {
  for (const field of fields) {
    if (
      typeof field === 'number' ||
      (typeof field === 'string' && /^-?\d+(?:\.\d+)?$/.test(field.trim()))
    ) {
      const number = Number(field)
      if (Number.isFinite(number)) {
        return number
      }
    }
  }
  return null
}

function billingTimestamp(value: unknown): number | null {
  const epoch = numberField(value)
  if (epoch !== null) {
    return epoch > 0 ? (epoch < 1e12 ? epoch * 1000 : epoch) : null
  }
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  const iso = value.trim().replace(' ', 'T')
  const date = Date.parse(
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(iso) ? `${iso}+08:00` : iso
  )
  return Number.isFinite(date) ? date : null
}

export function summarizeCodeBuddyCredits(
  resources: readonly Record<string, unknown>[],
  now: number
): NonNullable<ProviderRateLimits['creditBalance']> | null {
  let remaining = 0
  let expiresAt: number | null = null
  for (const row of resources) {
    const status = numberField(row.Status, row.status)
    if (status !== 0 && status !== 3) {
      return null
    }
    const start = billingTimestamp(row.CycleStartTime)
    const deadlines = [row.CycleEndTime, row.DeductionEndTime, row.ExpiredTime]
      .map(billingTimestamp)
      .filter((time): time is number => time !== null)
    const end = deadlines.length ? Math.min(...deadlines) : null
    if ((start !== null && start > now) || (end !== null && end <= now)) {
      continue
    }
    const balance = numberField(
      row.CycleCapacityRemainPrecise,
      row.CycleCapacityRemain,
      row.CapacityRemainPrecise,
      row.CapacityRemain
    )
    if (
      balance === null ||
      balance < 0 ||
      row.Unlimited === true ||
      row.unlimited === true ||
      numberField(
        row.CycleCapacitySizePrecise,
        row.CycleCapacitySize,
        row.CapacitySizePrecise,
        row.CapacitySize
      ) === -1
    ) {
      return null
    }
    remaining += balance
    if (balance > 0 && end !== null && (expiresAt === null || end < expiresAt)) {
      expiresAt = end
    }
  }
  return Number.isFinite(remaining) ? { remaining, expiresAt } : null
}

function failure(
  reason: UsageRateLimitFailureKind,
  status: 'error' | 'unavailable' = 'unavailable',
  retryAtMs?: number
): ProviderRateLimits {
  return {
    provider: 'codebuddy',
    session: null,
    weekly: null,
    status,
    updatedAt: Date.now(),
    error: null,
    usageMetadata: { failureKind: reason, source: 'web', retryAtMs }
  }
}

export async function fetchCodeBuddyCnUsage(
  readLaunchOverride: () => boolean,
  cycleSignal: AbortSignal
): Promise<ProviderRateLimits> {
  if (cycleSignal.aborted) {
    return failure('usage-unavailable')
  }
  const session = await readCodeBuddyCnSession(readLaunchOverride)
  if (session.status !== 'ok') {
    return failure(
      session.status === 'missing-session' ? 'missing-credentials' : 'usage-unavailable'
    )
  }
  const signal = AbortSignal.any([cycleSignal, AbortSignal.timeout(15_000)])
  const now = new Date()
  const end = new Date(now)
  end.setUTCFullYear(end.getUTCFullYear() + 101)
  const resources: Record<string, unknown>[] = []
  for (let page = 1; page <= 20; page++) {
    let response: Response
    try {
      response = await getMainHttpClient().fetch(BILLING_URL, {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        signal,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${session.token}`,
          'x-user-id': session.uid
        },
        body: JSON.stringify({
          PageNumber: page,
          PageSize: PAGE_SIZE,
          ProductCode: 'p_tcaca',
          Status: [0, 3],
          PackageEndTimeRangeBegin: billingTime.format(now),
          PackageEndTimeRangeEnd: billingTime.format(end)
        })
      })
    } catch {
      return failure('network', 'error')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 401 || response.status === 403) {
        return failure('stale-token')
      }
      if (response.status === 429) {
        const retryAt = parseUsageRetryAfterMs(response.headers.get('retry-after'))
        return failure('rate-limited', 'error', Math.max(retryAt ?? 0, Date.now() + 5 * 60_000))
      }
      return failure('server', 'error')
    }
    const payload = await readFetchResponseJsonWithinLimit(response, 512 * 1024).catch(
      () => undefined
    )
    const parsed = PageSchema.safeParse(payload)
    if (!parsed.success) {
      return failure('parse', 'error')
    }
    const { Accounts, TotalCount } = parsed.data.data.Response.Data
    resources.push(...Accounts)
    const count = numberField(TotalCount)
    if (
      (TotalCount !== undefined && (count === null || !Number.isSafeInteger(count))) ||
      (count !== null &&
        (count < resources.length || (!Accounts.length && count > resources.length)))
    ) {
      return failure('parse', 'error')
    }
    if (count === resources.length || (count === null && Accounts.length < PAGE_SIZE)) {
      const latest = await readCodeBuddyCnSession(readLaunchOverride)
      if (latest.status !== 'ok' || latest.uid !== session.uid || latest.token !== session.token) {
        return failure('usage-unavailable')
      }
      const updatedAt = Date.now()
      const creditBalance = summarizeCodeBuddyCredits(resources, updatedAt)
      return creditBalance
        ? {
            provider: 'codebuddy',
            session: null,
            weekly: null,
            creditBalance,
            status: 'ok',
            updatedAt,
            error: null,
            usageMetadata: { source: 'web' }
          }
        : failure('parse', 'error')
    }
  }
  return failure('parse', 'error')
}
