import { describe, expect, it } from 'vitest'
import {
  canSubmitGateDecision,
  filterByOrg,
  getQuotaSeverity,
  type OrcaBotSummary,
  type OrgQuotaSummary
} from './orca-view-model'

describe('Phase 3 UI orca-view-model', () => {
  it('filters bots and automations strictly by orgId', () => {
    const bots: OrcaBotSummary[] = [
      {
        id: 'lh-lead',
        orgId: 'learning-heroes',
        profileId: 'lh-prod',
        name: 'LH Lead Bot',
        status: 'idle',
        soulSummary: 'Watch-only coordinator',
        orcaCloudSignedIn: false
      },
      {
        id: 'qb-personal-bot',
        orgId: 'quibo-personal',
        profileId: 'qb-personal',
        name: 'Quibo Personal Bot',
        status: 'running',
        soulSummary: 'Personal dev assistant',
        orcaCloudSignedIn: false
      }
    ]
    expect(filterByOrg(bots, 'learning-heroes').map((b) => b.id)).toEqual(['lh-lead'])
    expect(filterByOrg(bots, 'quibo-personal').map((b) => b.id)).toEqual(['qb-personal-bot'])
  })

  it('computes quota severity thresholds (85% chore pause, 90% owner alert, 98% hard stop)', () => {
    const base: OrgQuotaSummary = {
      orgId: 'learning-heroes',
      profileId: 'lh-prod',
      activeAccountId: 'lh-claude-1',
      weeklyUsedPct: 40,
      chorePauseWeeklyPct: 85,
      ownerAlertWeeklyPct: 90,
      hardStopWeeklyPct: 98,
      autoSwitchEnabled: true
    }
    expect(getQuotaSeverity(base)).toBe('ok')
    expect(getQuotaSeverity({ ...base, weeklyUsedPct: 85 })).toBe('chore-paused')
    expect(getQuotaSeverity({ ...base, weeklyUsedPct: 91 })).toBe('owner-alert')
    expect(getQuotaSeverity({ ...base, weeklyUsedPct: 98 })).toBe('hard-stop')
  })

  it('requires owner role and non-empty signed approval ID for in-app Needs-you gates', () => {
    expect(canSubmitGateDecision({ isOwner: false, signedApprovalId: 'sig-1' })).toBe(false)
    expect(canSubmitGateDecision({ isOwner: true, signedApprovalId: '' })).toBe(false)
    expect(canSubmitGateDecision({ isOwner: true, signedApprovalId: 'sig-123' })).toBe(true)
  })
})
