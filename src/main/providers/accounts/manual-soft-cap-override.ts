import {
  softCapDemandWindows,
  softCapWindowKey,
  windowSoftCapThreshold,
  type AccountQuotaDemand
} from '#shared/agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'
import type { AccountSoftUsageCap, SoftUsageCapProvider } from '#shared/settings/soft-usage-caps'

const RESET_JITTER_MS = 5 * 60_000
const INITIAL_REFRESH_GRACE_MS = 60_000

type ManualSoftCapRecord = {
  accountId: string
  floor: number
  capKey: string
  baselineCaptured: boolean
  suppressed: Map<string, number | null>
}

type ManualSoftCapResolution = {
  beforeFloor: boolean
  suppressedSoftCapWindows?: ReadonlySet<string>
}

function formatCapKey(cap: AccountSoftUsageCap): string {
  return `${cap.sessionPercent ?? ''}:${cap.weeklyPercent ?? ''}`
}

function isUsableReading(
  provider: SoftUsageCapProvider,
  reading: ProviderRateLimits | null | undefined
): reading is ProviderRateLimits {
  return Boolean(
    reading && reading.status === 'ok' && (provider !== 'antigravity' || reading.error === null)
  )
}

function inspectOverCapWindows(
  reading: ProviderRateLimits,
  cap: AccountSoftUsageCap,
  now: number,
  demand?: AccountQuotaDemand
): { overCap: Map<string, number | null>; presentKeys: Set<string> } {
  const current = withoutResetWindows(reading, now)
  const overCap = new Map<string, number | null>()
  const presentKeys = new Set<string>()
  for (const window of softCapDemandWindows(current, demand)) {
    const key = softCapWindowKey(current, window)
    presentKeys.add(key)
    const threshold = windowSoftCapThreshold(current, window, cap)
    if (threshold < 100 && window.usedPercent >= threshold) {
      const resetAt =
        typeof window.resetsAt === 'number' && Number.isFinite(window.resetsAt)
          ? window.resetsAt
          : null
      overCap.set(key, resetAt)
    }
  }
  return { overCap, presentKeys }
}

/** Tracks soft-cap windows already crossed when a user manually selects an account so the immediate
 *  post-pick usage refresh does not undo the manual choice, while other windows and post-reset
 *  crossings still trigger switching. */
export class ManualSoftCapOverrideStore {
  private readonly records = new Map<SoftUsageCapProvider, ManualSoftCapRecord>()

  noteManualPick(args: {
    provider: SoftUsageCapProvider
    accountId: string
    floor: number
    cap: AccountSoftUsageCap | undefined
    reading: ProviderRateLimits | null | undefined
    now: number
    demand?: AccountQuotaDemand
  }): void {
    const { provider, accountId, floor, cap, reading, now, demand } = args
    if (floor <= 0 || !cap) {
      this.records.delete(provider)
      return
    }
    const capKey = formatCapKey(cap)
    if (isUsableReading(provider, reading)) {
      const { overCap } = inspectOverCapWindows(reading, cap, now, demand)
      this.records.set(provider, {
        accountId,
        floor,
        capKey,
        baselineCaptured: true,
        suppressed: overCap
      })
      return
    }
    this.records.set(provider, {
      accountId,
      floor,
      capKey,
      baselineCaptured: false,
      suppressed: new Map()
    })
  }

  resolve(args: {
    provider: SoftUsageCapProvider
    accountId: string | null | undefined
    floor: number
    isManualPick: boolean
    cap: AccountSoftUsageCap | undefined
    reading: ProviderRateLimits | null | undefined
    now: number
    demand?: AccountQuotaDemand
  }): ManualSoftCapResolution {
    const { provider, accountId, floor, isManualPick, cap, reading, now, demand } = args
    if (!isManualPick || !accountId || floor <= 0 || !cap) {
      return { beforeFloor: false }
    }
    const capKey = formatCapKey(cap)
    let record = this.records.get(provider)
    if (
      record &&
      (record.accountId !== accountId || record.floor !== floor || record.capKey !== capKey)
    ) {
      this.records.delete(provider)
      record = undefined
    }
    if (!isUsableReading(provider, reading)) {
      return {
        beforeFloor: false,
        ...(record?.suppressed.size
          ? { suppressedSoftCapWindows: new Set(record.suppressed.keys()) }
          : {})
      }
    }
    const { overCap, presentKeys } = inspectOverCapWindows(reading, cap, now, demand)
    if (reading.updatedAt <= floor) {
      this.records.set(provider, {
        accountId,
        floor,
        capKey,
        baselineCaptured: true,
        suppressed: overCap
      })
      return { beforeFloor: true }
    }
    if (record && !record.baselineCaptured) {
      record.baselineCaptured = true
      if (reading.updatedAt - floor <= INITIAL_REFRESH_GRACE_MS) {
        record.suppressed = overCap
      }
    }
    if (!record || record.suppressed.size === 0) {
      return { beforeFloor: false }
    }
    for (const [key, savedResetAt] of record.suppressed) {
      if (savedResetAt !== null && now >= savedResetAt) {
        record.suppressed.delete(key)
        continue
      }
      if (!presentKeys.has(key)) {
        continue
      }
      if (!overCap.has(key)) {
        record.suppressed.delete(key)
        continue
      }
      const currentResetAt = overCap.get(key) ?? null
      if (
        savedResetAt !== null &&
        currentResetAt !== null &&
        currentResetAt > savedResetAt + RESET_JITTER_MS
      ) {
        record.suppressed.delete(key)
      } else if (savedResetAt === null && currentResetAt !== null) {
        record.suppressed.set(key, currentResetAt)
      }
    }
    return {
      beforeFloor: false,
      ...(record.suppressed.size > 0
        ? { suppressedSoftCapWindows: new Set(record.suppressed.keys()) }
        : {})
    }
  }

  clear(provider?: SoftUsageCapProvider): void {
    if (provider) {
      this.records.delete(provider)
    } else {
      this.records.clear()
    }
  }
}

export const manualSoftCapOverrides = new ManualSoftCapOverrideStore()
