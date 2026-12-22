import type { OrcaAdapter } from './adapter'
import type { OrcaCaller } from './types'

export type OrgTaskKind = 'chore' | 'ticket' | 'urgent'

export type OrcaAccountUsageSnapshot = {
  readonly accountId: string
  readonly active: boolean
  readonly weeklyUsedPct: number
  readonly fiveHourUsedPct?: number
  readonly resetAt?: string
}

export type OrgQuotaPolicy = {
  readonly orgId: string
  readonly chorePauseWeeklyPct: number
  readonly ownerAlertWeeklyPct: number
  readonly hardStopWeeklyPct: number
  readonly maxDailyInvocations: number
}

export type OrgQuotaDecisionKind = 'allow' | 'switch-account' | 'pause-chore' | 'hard-stop'

export type OrgQuotaEvaluation = {
  readonly orgId: string
  readonly allowed: boolean
  readonly decision: OrgQuotaDecisionKind
  readonly activeAccountId: string | null
  readonly recommendedAccountId: string | null
  readonly weeklyUsedPct: number
  readonly dailyInvocations: number
  readonly alertOwner: boolean
  readonly reason: string
}

export const DEFAULT_ORG_QUOTA_THRESHOLDS = {
  chorePauseWeeklyPct: 85,
  ownerAlertWeeklyPct: 90,
  hardStopWeeklyPct: 98,
  maxDailyInvocations: 200
} as const

export function createDefaultOrgQuotaPolicy(
  orgId: string,
  overrides?: Partial<Omit<OrgQuotaPolicy, 'orgId'>>
): OrgQuotaPolicy {
  return {
    orgId,
    chorePauseWeeklyPct:
      overrides?.chorePauseWeeklyPct ?? DEFAULT_ORG_QUOTA_THRESHOLDS.chorePauseWeeklyPct,
    ownerAlertWeeklyPct:
      overrides?.ownerAlertWeeklyPct ?? DEFAULT_ORG_QUOTA_THRESHOLDS.ownerAlertWeeklyPct,
    hardStopWeeklyPct:
      overrides?.hardStopWeeklyPct ?? DEFAULT_ORG_QUOTA_THRESHOLDS.hardStopWeeklyPct,
    maxDailyInvocations:
      overrides?.maxDailyInvocations ?? DEFAULT_ORG_QUOTA_THRESHOLDS.maxDailyInvocations
  }
}

export function normalizeAccountSnapshots(raw: unknown): OrcaAccountUsageSnapshot[] {
  let list: unknown[] = []
  if (Array.isArray(raw)) {
    list = raw
  } else if (typeof raw === 'object' && raw !== null) {
    const rec = raw as Record<string, unknown>
    if (Array.isArray(rec.accounts)) {
      list = rec.accounts
    } else {
      for (const value of Object.values(rec)) {
        if (typeof value === 'object' && value !== null) {
          const provider = value as { accounts?: unknown; activeAccountId?: unknown }
          if (Array.isArray(provider.accounts)) {
            for (const entry of provider.accounts) {
              if (typeof entry === 'object' && entry !== null) {
                const entryRec = entry as Record<string, unknown>
                const id =
                  typeof entryRec.accountId === 'string'
                    ? entryRec.accountId
                    : typeof entryRec.id === 'string'
                      ? entryRec.id
                      : null
                list.push({
                  ...entryRec,
                  active:
                    Boolean(entryRec.active) || (id !== null && id === provider.activeAccountId)
                })
              }
            }
          }
        }
      }
    }
  }

  const snapshots: OrcaAccountUsageSnapshot[] = []
  for (const item of list) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const rec = item as Record<string, unknown>
    const accountId =
      typeof rec.accountId === 'string' ? rec.accountId : typeof rec.id === 'string' ? rec.id : null
    if (!accountId) {
      continue
    }
    const weeklyUsedPct =
      typeof rec.weeklyUsedPct === 'number'
        ? rec.weeklyUsedPct
        : typeof rec.weeklyPercent === 'number'
          ? rec.weeklyPercent
          : 0
    const fiveHourUsedPct =
      typeof rec.fiveHourUsedPct === 'number'
        ? rec.fiveHourUsedPct
        : typeof rec.fiveHourPercent === 'number'
          ? rec.fiveHourPercent
          : undefined
    snapshots.push({
      accountId,
      active: Boolean(rec.active),
      weeklyUsedPct,
      fiveHourUsedPct,
      resetAt: typeof rec.resetAt === 'string' ? rec.resetAt : undefined
    })
  }
  return snapshots
}

export type OrgUsageQuotaManagerOptions = {
  readonly adapter: OrcaAdapter
  readonly policies: readonly OrgQuotaPolicy[]
  readonly autoSwitchAccounts?: boolean
  readonly onOwnerAlert?: (evaluation: OrgQuotaEvaluation) => void
  readonly now?: () => Date
}

/**
 * Layers per-org usage limits on top of Orca's native claude-accounts / rate-limits
 * through the thin OrcaAdapter without modifying any Orca upstream files.
 */
export class OrgUsageQuotaManager {
  private readonly adapter: OrcaAdapter
  private readonly policies = new Map<string, OrgQuotaPolicy>()
  private readonly dailyCounts = new Map<string, { dayKey: string; count: number }>()
  private readonly autoSwitchAccounts: boolean
  private readonly onOwnerAlert?: (evaluation: OrgQuotaEvaluation) => void
  private readonly now: () => Date

  constructor(options: OrgUsageQuotaManagerOptions) {
    this.adapter = options.adapter
    this.autoSwitchAccounts = options.autoSwitchAccounts ?? true
    this.onOwnerAlert = options.onOwnerAlert
    this.now = options.now ?? (() => new Date())
    for (const policy of options.policies) {
      this.policies.set(policy.orgId, policy)
    }
  }

  getPolicy(orgId: string): OrgQuotaPolicy {
    return this.policies.get(orgId) ?? createDefaultOrgQuotaPolicy(orgId)
  }

  recordInvocation(orgId: string): number {
    const dayKey = this.currentDayKey()
    const current = this.dailyCounts.get(orgId)
    const next = current && current.dayKey === dayKey ? current.count + 1 : 1
    this.dailyCounts.set(orgId, { dayKey, count: next })
    return next
  }

  getDailyInvocations(orgId: string): number {
    const dayKey = this.currentDayKey()
    const current = this.dailyCounts.get(orgId)
    return current && current.dayKey === dayKey ? current.count : 0
  }

  async evaluate(
    caller: OrcaCaller,
    orgId: string,
    taskKind: OrgTaskKind = 'ticket'
  ): Promise<OrgQuotaEvaluation> {
    const policy = this.getPolicy(orgId)
    const dailyInvocations = this.getDailyInvocations(orgId)

    if (dailyInvocations >= policy.maxDailyInvocations) {
      const result: OrgQuotaEvaluation = {
        orgId,
        allowed: false,
        decision: 'hard-stop',
        activeAccountId: null,
        recommendedAccountId: null,
        weeklyUsedPct: 0,
        dailyInvocations,
        alertOwner: true,
        reason: `Org "${orgId}" reached daily invocation cap (${dailyInvocations}/${policy.maxDailyInvocations})`
      }
      this.onOwnerAlert?.(result)
      return result
    }

    const rawAccounts = await this.adapter.listAccounts(caller, orgId)
    const accounts = normalizeAccountSnapshots(rawAccounts)
    const active = accounts.find((a) => a.active) ?? accounts[0] ?? null
    const weeklyUsedPct = active?.weeklyUsedPct ?? 0

    const fallbackAccount = accounts
      .filter(
        (a) => a.accountId !== active?.accountId && a.weeklyUsedPct < policy.chorePauseWeeklyPct
      )
      .sort((a, b) => a.weeklyUsedPct - b.weeklyUsedPct)[0]

    const alertOwner = weeklyUsedPct >= policy.ownerAlertWeeklyPct

    if (weeklyUsedPct >= policy.hardStopWeeklyPct) {
      if (fallbackAccount) {
        if (this.autoSwitchAccounts) {
          await this.adapter.selectAccount(caller, orgId, fallbackAccount.accountId)
        }
        const switched: OrgQuotaEvaluation = {
          orgId,
          allowed: true,
          decision: 'switch-account',
          activeAccountId: active?.accountId ?? null,
          recommendedAccountId: fallbackAccount.accountId,
          weeklyUsedPct,
          dailyInvocations,
          alertOwner,
          reason: `Switched org "${orgId}" from "${active?.accountId}" (${weeklyUsedPct}%) to "${fallbackAccount.accountId}" (${fallbackAccount.weeklyUsedPct}%)`
        }
        if (alertOwner) {
          this.onOwnerAlert?.(switched)
        }
        return switched
      }

      const stopped: OrgQuotaEvaluation = {
        orgId,
        allowed: false,
        decision: 'hard-stop',
        activeAccountId: active?.accountId ?? null,
        recommendedAccountId: null,
        weeklyUsedPct,
        dailyInvocations,
        alertOwner: true,
        reason: `Org "${orgId}" weekly Claude quota (${weeklyUsedPct}%) reached hard stop (${policy.hardStopWeeklyPct}%)`
      }
      this.onOwnerAlert?.(stopped)
      return stopped
    }

    if (taskKind === 'chore' && weeklyUsedPct >= policy.chorePauseWeeklyPct) {
      if (fallbackAccount) {
        if (this.autoSwitchAccounts) {
          await this.adapter.selectAccount(caller, orgId, fallbackAccount.accountId)
        }
        const switched: OrgQuotaEvaluation = {
          orgId,
          allowed: true,
          decision: 'switch-account',
          activeAccountId: active?.accountId ?? null,
          recommendedAccountId: fallbackAccount.accountId,
          weeklyUsedPct,
          dailyInvocations,
          alertOwner,
          reason: `Switched org "${orgId}" for chore to "${fallbackAccount.accountId}" (${fallbackAccount.weeklyUsedPct}%)`
        }
        if (alertOwner) {
          this.onOwnerAlert?.(switched)
        }
        return switched
      }

      const paused: OrgQuotaEvaluation = {
        orgId,
        allowed: false,
        decision: 'pause-chore',
        activeAccountId: active?.accountId ?? null,
        recommendedAccountId: null,
        weeklyUsedPct,
        dailyInvocations,
        alertOwner,
        reason: `Paused chore for org "${orgId}": weekly quota ${weeklyUsedPct}% >= ${policy.chorePauseWeeklyPct}%`
      }
      if (alertOwner) {
        this.onOwnerAlert?.(paused)
      }
      return paused
    }

    const allowed: OrgQuotaEvaluation = {
      orgId,
      allowed: true,
      decision: 'allow',
      activeAccountId: active?.accountId ?? null,
      recommendedAccountId: null,
      weeklyUsedPct,
      dailyInvocations,
      alertOwner,
      reason: alertOwner
        ? `Allowed with owner alert: org "${orgId}" at ${weeklyUsedPct}% weekly quota`
        : 'Within org quota'
    }
    if (alertOwner) {
      this.onOwnerAlert?.(allowed)
    }
    return allowed
  }

  private currentDayKey(): string {
    return this.now().toISOString().slice(0, 10)
  }
}
