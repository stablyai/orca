import {
  softCapDemandWindows,
  softCapWindowKey,
  windowSoftCapThreshold,
  type AccountQuotaDemand
} from '#shared/agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'
import {
  normalizeManualSoftCapOverrides,
  readAccountSoftUsageCap,
  sameManualSoftCapOverrides,
  type AccountSoftUsageCap,
  type ManualSoftCapOverrides,
  type SoftUsageCapProvider,
  type SoftUsageCaps
} from '#shared/settings/soft-usage-caps'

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

type ManualSoftCapPersistence = {
  read: () => ManualSoftCapOverrides | undefined
  write: (next: ManualSoftCapOverrides | undefined) => void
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
 *  post-pick usage refresh and app restarts do not undo the manual choice, while other windows and
 *  post-reset crossings still trigger switching. */
export class ManualSoftCapOverrideStore {
  private readonly records = new Map<SoftUsageCapProvider, ManualSoftCapRecord>()
  private persistence: ManualSoftCapPersistence | null = null
  private lastPersisted: ManualSoftCapOverrides | undefined = undefined

  attachPersistence(persistence: ManualSoftCapPersistence | null): void {
    this.persistence = persistence
    this.records.clear()
    const restored = persistence ? normalizeManualSoftCapOverrides(persistence.read()) : undefined
    this.lastPersisted = restored
    if (!restored) {
      return
    }
    for (const [provider, entry] of Object.entries(restored)) {
      if (!entry) {
        continue
      }
      if (provider === 'claude' || provider === 'codex' || provider === 'antigravity') {
        this.records.set(provider, {
          accountId: entry.accountId,
          floor: entry.floor,
          capKey: entry.capKey,
          baselineCaptured: entry.baselineCaptured,
          suppressed: new Map(Object.entries(entry.suppressed))
        })
      }
    }
  }

  private toPersisted(): ManualSoftCapOverrides | undefined {
    const next: ManualSoftCapOverrides = {}
    let count = 0
    for (const [provider, record] of this.records) {
      if (record.baselineCaptured && record.suppressed.size === 0) {
        continue
      }
      const suppressed: Record<string, number | null> = {}
      for (const [key, resetAt] of record.suppressed) {
        suppressed[key] = resetAt
      }
      next[provider] = {
        accountId: record.accountId,
        floor: record.floor,
        capKey: record.capKey,
        baselineCaptured: record.baselineCaptured,
        suppressed
      }
      count += 1
    }
    return count > 0 ? next : undefined
  }

  private persistIfChanged(): void {
    if (!this.persistence) {
      return
    }
    const next = this.toPersisted()
    if (sameManualSoftCapOverrides(this.lastPersisted, next)) {
      return
    }
    this.lastPersisted = next
    this.persistence.write(next)
  }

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
      this.persistIfChanged()
      return
    }
    const capKey = formatCapKey(cap)
    if (isUsableReading(provider, reading)) {
      const { overCap } = inspectOverCapWindows(reading, cap, now, demand)
      if (overCap.size > 0) {
        this.records.set(provider, {
          accountId,
          floor,
          capKey,
          baselineCaptured: true,
          suppressed: overCap
        })
      } else {
        this.records.delete(provider)
      }
      this.persistIfChanged()
      return
    }
    this.records.set(provider, {
      accountId,
      floor,
      capKey,
      baselineCaptured: false,
      suppressed: new Map()
    })
    this.persistIfChanged()
  }

  reconcileConfiguredCaps(
    provider: SoftUsageCapProvider,
    settings: { softUsageCaps?: SoftUsageCaps } | undefined
  ): void {
    const record = this.records.get(provider)
    if (!record) {
      return
    }
    const currentCap = readAccountSoftUsageCap(settings, provider, record.accountId)
    if (!currentCap || formatCapKey(currentCap) !== record.capKey) {
      this.records.delete(provider)
      this.persistIfChanged()
    }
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
    // Do not clear records when a caller omits `cap` (hard-refusal gates intentionally ignore soft caps).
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
      this.persistIfChanged()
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
      if (overCap.size > 0) {
        this.records.set(provider, {
          accountId,
          floor,
          capKey,
          baselineCaptured: true,
          suppressed: overCap
        })
      } else {
        this.records.delete(provider)
      }
      this.persistIfChanged()
      return { beforeFloor: true }
    }
    if (record && !record.baselineCaptured) {
      record.baselineCaptured = true
      if (reading.updatedAt - floor <= INITIAL_REFRESH_GRACE_MS) {
        record.suppressed = overCap
      }
      if (record.suppressed.size === 0) {
        this.records.delete(provider)
        record = undefined
      }
      this.persistIfChanged()
    }
    if (!record || record.suppressed.size === 0) {
      return { beforeFloor: false }
    }
    let mutated = false
    for (const [key, savedResetAt] of record.suppressed) {
      if (savedResetAt !== null && now >= savedResetAt) {
        record.suppressed.delete(key)
        mutated = true
        continue
      }
      if (!presentKeys.has(key)) {
        continue
      }
      if (!overCap.has(key)) {
        record.suppressed.delete(key)
        mutated = true
        continue
      }
      const currentResetAt = overCap.get(key) ?? null
      if (
        savedResetAt !== null &&
        currentResetAt !== null &&
        currentResetAt > savedResetAt + RESET_JITTER_MS
      ) {
        record.suppressed.delete(key)
        mutated = true
      } else if (savedResetAt === null && currentResetAt !== null) {
        record.suppressed.set(key, currentResetAt)
        mutated = true
      }
    }
    if (record.suppressed.size === 0) {
      this.records.delete(provider)
      mutated = true
    }
    if (mutated) {
      this.persistIfChanged()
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
      this.persistIfChanged()
      return
    }
    this.records.clear()
    this.persistIfChanged()
  }

  reset(): void {
    this.persistence = null
    this.lastPersisted = undefined
    this.records.clear()
  }
}

export const manualSoftCapOverrides = new ManualSoftCapOverrideStore()
