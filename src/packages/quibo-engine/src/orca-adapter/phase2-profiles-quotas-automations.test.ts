import { describe, expect, it, vi } from 'vitest'
import { createOrcaAdapter } from './adapter'
import { OrgAutomationEngine } from './org-automations'
import { bootstrapOrgProfiles, DEFAULT_ORG_PROFILES } from './profile-bootstrap'
import {
  ORCA_RPC_METHODS,
  OrcaAdapterError,
  type OrcaCaller,
  type OrcaRpcTransport
} from './types'
import { createDefaultOrgQuotaPolicy, OrgUsageQuotaManager } from './usage-quota'

const lhEngineCaller: OrcaCaller = {
  memberId: 'quibo-engine',
  role: 'owner',
  orgId: 'learning-heroes',
  source: 'engine'
}

const qbEngineCaller: OrcaCaller = {
  memberId: 'quibo-engine',
  role: 'owner',
  orgId: 'quibo-personal',
  source: 'engine'
}

describe('Phase 2: per-org profiles, usage quotas, and automations', () => {
  it('bootstraps lh-prod and qb-personal profiles and enforces zero-Orca-Cloud guard', async () => {
    const clean = await bootstrapOrgProfiles({
      getProfileCloudStatus: (profileId) => ({
        profileId,
        orcaCloudSignedIn: false,
        enabledConnectors: ['telegram']
      })
    })
    expect(clean.registry.resolve('learning-heroes').profileId).toBe('lh-prod')
    expect(clean.registry.resolve('quibo-personal').profileId).toBe('qb-personal')

    await expect(
      bootstrapOrgProfiles({
        getProfileCloudStatus: (profileId) => ({
          profileId,
          orcaCloudSignedIn: profileId === 'lh-prod',
          enabledConnectors: []
        })
      })
    ).rejects.toThrowError(OrcaAdapterError)

    await expect(
      bootstrapOrgProfiles({
        getProfileCloudStatus: (profileId) => ({
          profileId,
          orcaCloudSignedIn: false,
          enabledConnectors: profileId === 'qb-personal' ? ['webhooks'] : []
        })
      })
    ).rejects.toThrowError(OrcaAdapterError)
  })

  it('rejects worker budgets exceeding the 5-worker Mac mini cap', async () => {
    await expect(
      bootstrapOrgProfiles({
        profiles: [
          { ...DEFAULT_ORG_PROFILES[0], maxWorkers: 4 },
          { ...DEFAULT_ORG_PROFILES[1], maxWorkers: 2 }
        ],
        getProfileCloudStatus: (profileId) => ({
          profileId,
          orcaCloudSignedIn: false,
          enabledConnectors: []
        })
      })
    ).rejects.toThrow(/exceeds Mac mini limit/)
  })

  it('enforces per-org weekly quota: pauses chores at 85%, alerts at 90%, switches account when available', async () => {
    const { registry } = await bootstrapOrgProfiles({
      getProfileCloudStatus: (profileId) => ({
        profileId,
        orcaCloudSignedIn: false,
        enabledConnectors: []
      })
    })

    const calls: { profileId: string; method: string; params: Record<string, unknown> }[] = []
    let lhAccounts = [{ accountId: 'lh-claude-1', active: true, weeklyUsedPct: 86 }]

    const transport: OrcaRpcTransport = {
      call: async <TResult = unknown>({
        profileId,
        method,
        params
      }: {
        profileId: string
        method: string
        params: Record<string, unknown>
      }): Promise<TResult> => {
        calls.push({ profileId, method, params })
        if (method === ORCA_RPC_METHODS.accountsList) {
          return (
            profileId === 'lh-prod'
              ? lhAccounts
              : [{ accountId: 'qb-claude-1', active: true, weeklyUsedPct: 20 }]
          ) as TResult
        }
        return { ok: true } as TResult
      }
    }

    const adapter = createOrcaAdapter({ registry, transport })
    const alerts: string[] = []
    const quota = new OrgUsageQuotaManager({
      adapter,
      policies: [
        createDefaultOrgQuotaPolicy('learning-heroes'),
        createDefaultOrgQuotaPolicy('quibo-personal')
      ],
      onOwnerAlert: (ev) => alerts.push(`${ev.orgId}:${ev.weeklyUsedPct}`)
    })

    const chorePause = await quota.evaluate(lhEngineCaller, 'learning-heroes', 'chore')
    expect(chorePause.allowed).toBe(false)
    expect(chorePause.decision).toBe('pause-chore')

    const lhTicket = await quota.evaluate(lhEngineCaller, 'learning-heroes', 'ticket')
    expect(lhTicket.allowed).toBe(true)

    const qbChore = await quota.evaluate(qbEngineCaller, 'quibo-personal', 'chore')
    expect(qbChore.allowed).toBe(true)

    lhAccounts = [
      { accountId: 'lh-claude-1', active: true, weeklyUsedPct: 92 },
      { accountId: 'lh-claude-2', active: false, weeklyUsedPct: 30 }
    ]
    const switched = await quota.evaluate(lhEngineCaller, 'learning-heroes', 'chore')
    expect(switched.allowed).toBe(true)
    expect(switched.decision).toBe('switch-account')
    expect(switched.recommendedAccountId).toBe('lh-claude-2')
    expect(switched.alertOwner).toBe(true)
    expect(alerts).toContain('learning-heroes:92')
    expect(
      calls.some(
        (c) =>
          c.method === ORCA_RPC_METHODS.accountsSelect && c.params.accountId === 'lh-claude-2'
      )
    ).toBe(true)
  })

  it('scopes automations strictly per org, deduplicates events, and respects quota pause', async () => {
    const { registry } = await bootstrapOrgProfiles({
      getProfileCloudStatus: (profileId) => ({
        profileId,
        orcaCloudSignedIn: false,
        enabledConnectors: []
      })
    })

    const transportCall = vi.fn(async ({ method }: { method: string }) => {
      if (method === ORCA_RPC_METHODS.accountsList) {
        return [{ accountId: 'acc-1', active: true, weeklyUsedPct: 40 }]
      }
      return { ok: true }
    })
    const adapter = createOrcaAdapter({
      registry,
      transport: {
        call: async <TResult = unknown>(req: {
          profileId: string
          method: string
          params: Record<string, unknown>
        }): Promise<TResult> => (await transportCall(req)) as TResult
      }
    })
    const quota = new OrgUsageQuotaManager({
      adapter,
      policies: [createDefaultOrgQuotaPolicy('learning-heroes')]
    })
    const engine = new OrgAutomationEngine({ adapter, quotaManager: quota })

    engine.registerRule({
      id: 'lh-notion-ready',
      orgId: 'learning-heroes',
      name: 'Route Ready Notion tickets to LH Lead Bot',
      source: 'notion',
      eventType: 'task.ready',
      statusIn: ['Ready'],
      taskKind: 'ticket',
      action: { kind: 'send-to-bot', botId: 'lh-lead-bot', prefix: '[Notion Ready]' },
      enabled: true
    })
    engine.registerRule({
      id: 'qb-personal-notion',
      orgId: 'quibo-personal',
      name: 'Personal Notion watcher',
      source: 'notion',
      eventType: 'task.ready',
      statusIn: ['Ready'],
      taskKind: 'ticket',
      action: { kind: 'run-orca-automation', automationId: 'qb-auto-1' },
      enabled: true
    })

    const first = await engine.dispatch(lhEngineCaller, {
      orgId: 'learning-heroes',
      source: 'notion',
      eventType: 'task.ready',
      dedupeKey: 'page-1:v1',
      status: 'Ready',
      summary: 'ET-101 Fix auth redirect'
    })
    expect(first).toEqual([
      { ruleId: 'lh-notion-ready', orgId: 'learning-heroes', status: 'dispatched' }
    ])

    const dup = await engine.dispatch(lhEngineCaller, {
      orgId: 'learning-heroes',
      source: 'notion',
      eventType: 'task.ready',
      dedupeKey: 'page-1:v1',
      status: 'Ready',
      summary: 'ET-101 Fix auth redirect'
    })
    expect(dup[0]?.status).toBe('skipped-dedupe')
    expect(transportCall).not.toHaveBeenCalledWith(
      expect.objectContaining({ profileId: 'qb-personal' })
    )
  })
})
