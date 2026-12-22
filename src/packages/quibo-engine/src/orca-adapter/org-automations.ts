import type { OrcaAdapter } from './adapter'
import type { OrcaCaller } from './types'
import type { OrgTaskKind, OrgUsageQuotaManager } from './usage-quota'

export type OrgTriggerSource = 'notion' | 'github' | 'webhook' | 'schedule'

export type OrgTriggerEvent = {
  readonly orgId: string
  readonly source: OrgTriggerSource
  readonly eventType: string
  readonly dedupeKey: string
  readonly status?: string
  readonly labels?: readonly string[]
  readonly summary: string
  readonly payload?: Record<string, unknown>
}

export type OrgAutomationRule = {
  readonly id: string
  readonly orgId: string
  readonly name: string
  readonly source: OrgTriggerSource
  readonly eventType?: string
  readonly statusIn?: readonly string[]
  readonly labelsAny?: readonly string[]
  readonly taskKind: OrgTaskKind
  readonly action:
    | { readonly kind: 'run-orca-automation'; readonly automationId: string }
    | { readonly kind: 'send-to-bot'; readonly botId: string; readonly prefix?: string }
  readonly cooldownMs?: number
  readonly enabled: boolean
  readonly dryRun?: boolean
}

export type OrgAutomationDispatchResult = {
  readonly ruleId: string
  readonly orgId: string
  readonly status:
    | 'dispatched'
    | 'dry-run'
    | 'skipped-dedupe'
    | 'skipped-cooldown'
    | 'blocked-quota'
  readonly reason?: string
}

export type OrgAutomationEngineOptions = {
  readonly adapter: OrcaAdapter
  readonly quotaManager?: OrgUsageQuotaManager
  readonly now?: () => Date
}

/**
 * Per-org automation dispatcher in quibo-engine.
 * Strictly scopes rules by orgId, deduplicates events, respects per-org quota limits,
 * and dispatches exclusively through OrcaAdapter (never cross-org).
 */
export class OrgAutomationEngine {
  private readonly adapter: OrcaAdapter
  private readonly quotaManager?: OrgUsageQuotaManager
  private readonly now: () => Date
  private readonly rules = new Map<string, OrgAutomationRule>()
  private readonly seenDedupeKeys = new Set<string>()
  private readonly lastRunAt = new Map<string, number>()

  constructor(options: OrgAutomationEngineOptions) {
    this.adapter = options.adapter
    this.quotaManager = options.quotaManager
    this.now = options.now ?? (() => new Date())
  }

  registerRule(rule: OrgAutomationRule): void {
    const key = `${rule.orgId}:${rule.id}`
    if (this.rules.has(key)) {
      throw new Error(`Automation rule "${rule.id}" already registered for org "${rule.orgId}"`)
    }
    this.rules.set(key, rule)
  }

  listRulesForOrg(orgId: string): OrgAutomationRule[] {
    return [...this.rules.values()].filter((rule) => rule.orgId === orgId)
  }

  async dispatch(
    caller: OrcaCaller,
    event: OrgTriggerEvent
  ): Promise<OrgAutomationDispatchResult[]> {
    const matching = this.listRulesForOrg(event.orgId).filter((rule) =>
      this.matchesRule(rule, event)
    )
    const results: OrgAutomationDispatchResult[] = []

    for (const rule of matching) {
      const dedupeId = `${rule.orgId}:${rule.id}:${event.dedupeKey}`
      if (this.seenDedupeKeys.has(dedupeId)) {
        results.push({
          ruleId: rule.id,
          orgId: rule.orgId,
          status: 'skipped-dedupe',
          reason: `Duplicate event "${event.dedupeKey}"`
        })
        continue
      }

      const ruleKey = `${rule.orgId}:${rule.id}`
      const nowMs = this.now().getTime()
      const prevMs = this.lastRunAt.get(ruleKey)
      if (rule.cooldownMs && prevMs !== undefined && nowMs - prevMs < rule.cooldownMs) {
        results.push({
          ruleId: rule.id,
          orgId: rule.orgId,
          status: 'skipped-cooldown',
          reason: `Cooldown active (${nowMs - prevMs}ms < ${rule.cooldownMs}ms)`
        })
        continue
      }

      if (this.quotaManager) {
        const quota = await this.quotaManager.evaluate(caller, rule.orgId, rule.taskKind)
        if (!quota.allowed) {
          results.push({
            ruleId: rule.id,
            orgId: rule.orgId,
            status: 'blocked-quota',
            reason: quota.reason
          })
          continue
        }
      }

      this.seenDedupeKeys.add(dedupeId)
      this.lastRunAt.set(ruleKey, nowMs)

      if (rule.dryRun) {
        results.push({
          ruleId: rule.id,
          orgId: rule.orgId,
          status: 'dry-run',
          reason: 'Rule configured in dry-run mode'
        })
        continue
      }

      if (rule.action.kind === 'run-orca-automation') {
        await this.adapter.runAutomationNow(caller, rule.orgId, rule.action.automationId)
      } else {
        const text = rule.action.prefix ? `${rule.action.prefix}\n${event.summary}` : event.summary
        await this.adapter.sendToBot(caller, rule.orgId, {
          botId: rule.action.botId,
          text
        })
      }

      this.quotaManager?.recordInvocation(rule.orgId)
      results.push({
        ruleId: rule.id,
        orgId: rule.orgId,
        status: 'dispatched'
      })
    }

    return results
  }

  private matchesRule(rule: OrgAutomationRule, event: OrgTriggerEvent): boolean {
    if (!rule.enabled) {
      return false
    }
    if (rule.orgId !== event.orgId) {
      return false
    }
    if (rule.source !== event.source) {
      return false
    }
    if (rule.eventType && rule.eventType !== event.eventType) {
      return false
    }
    if (rule.statusIn && rule.statusIn.length > 0) {
      if (!event.status || !rule.statusIn.includes(event.status)) {
        return false
      }
    }
    if (rule.labelsAny && rule.labelsAny.length > 0) {
      const eventLabels = new Set(event.labels ?? [])
      if (!rule.labelsAny.some((label) => eventLabels.has(label))) {
        return false
      }
    }
    return true
  }
}
