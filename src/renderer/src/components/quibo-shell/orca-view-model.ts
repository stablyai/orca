export type OrcaBotStatus = 'idle' | 'running' | 'paused' | 'error'

export type OrcaBotSummary = {
  readonly id: string
  readonly orgId: string
  readonly profileId: string
  readonly name: string
  readonly status: OrcaBotStatus
  readonly soulSummary: string
  readonly orcaCloudSignedIn: boolean
}

export type OrcaAutomationSummary = {
  readonly id: string
  readonly orgId: string
  readonly name: string
  readonly source: 'notion' | 'github' | 'webhook' | 'schedule'
  readonly enabled: boolean
  readonly dryRun: boolean
  readonly lastRunStatus: 'dispatched' | 'dry-run' | 'blocked-quota' | 'never'
}

export type OrgQuotaSummary = {
  readonly orgId: string
  readonly profileId: string
  readonly activeAccountId: string
  readonly weeklyUsedPct: number
  readonly chorePauseWeeklyPct: number
  readonly ownerAlertWeeklyPct: number
  readonly hardStopWeeklyPct: number
  readonly autoSwitchEnabled: boolean
}

export type QuotaSeverity = 'ok' | 'chore-paused' | 'owner-alert' | 'hard-stop'

export type NeedsYouGateKind = 'spec' | 'merge' | 'deploy'

export type NeedsYouOrcaGate = {
  readonly gateId: string
  readonly orgId: string
  readonly ticketKey: string
  readonly kind: NeedsYouGateKind
  readonly summary: string
  readonly slackMirrorEnabled: boolean
}

export function filterByOrg<T extends { readonly orgId: string }>(
  items: readonly T[],
  orgId: string
): T[] {
  return items.filter((item) => item.orgId === orgId)
}

export function getQuotaSeverity(quota: OrgQuotaSummary): QuotaSeverity {
  if (quota.weeklyUsedPct >= quota.hardStopWeeklyPct) {
    return 'hard-stop'
  }
  if (quota.weeklyUsedPct >= quota.ownerAlertWeeklyPct) {
    return 'owner-alert'
  }
  if (quota.weeklyUsedPct >= quota.chorePauseWeeklyPct) {
    return 'chore-paused'
  }
  return 'ok'
}

export function canSubmitGateDecision(input: {
  readonly isOwner: boolean
  readonly signedApprovalId?: string | null
}): boolean {
  if (!input.isOwner) {
    return false
  }
  return Boolean(input.signedApprovalId && input.signedApprovalId.trim().length > 0)
}
