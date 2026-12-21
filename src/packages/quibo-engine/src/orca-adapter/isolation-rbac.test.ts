import { describe, expect, it } from 'vitest'
import {
  OrcaAdapterError,
  OrgProfileRegistry,
  createInMemoryOrcaTransport,
  createOrcaAdapter,
  type OrcaAuditEntry,
  type OrcaCaller
} from './index'

function makeHarness() {
  const registry = new OrgProfileRegistry([
    { orgId: 'lh', profileId: 'lh-prod', endpoint: 'ws://100.110.82.11:7751', maxWorkers: 5 },
    { orgId: 'qb', profileId: 'qb-personal', endpoint: 'ws://100.110.82.11:7752', maxWorkers: 3 }
  ])
  const { transport, state } = createInMemoryOrcaTransport()
  const audit: OrcaAuditEntry[] = []
  const adapter = createOrcaAdapter({
    registry,
    transport,
    onAudit: (entry) => audit.push(entry)
  })
  return { registry, state, audit, adapter }
}

describe('orca-adapter per-org isolation', () => {
  it('refuses to bind two orgs to the same Orca profile or endpoint', () => {
    const registry = new OrgProfileRegistry([
      { orgId: 'lh', profileId: 'lh-prod', endpoint: 'ws://100.110.82.11:7751', maxWorkers: 5 }
    ])

    expect(() =>
      registry.register({
        orgId: 'qb',
        profileId: 'lh-prod',
        endpoint: 'ws://100.110.82.11:7752',
        maxWorkers: 2
      })
    ).toThrowError(OrcaAdapterError)

    expect(() =>
      registry.register({
        orgId: 'qb',
        profileId: 'qb-personal',
        endpoint: 'ws://100.110.82.11:7751',
        maxWorkers: 2
      })
    ).toThrowError(OrcaAdapterError)
  })

  it('isolates bots and automations between org A (lh) and org B (qb)', async () => {
    const { adapter } = makeHarness()
    const lhOwner: OrcaCaller = { memberId: 'omar', orgId: 'lh', role: 'owner', source: 'app' }
    const qbOwner: OrcaCaller = { memberId: 'omar', orgId: 'qb', role: 'owner', source: 'app' }

    await adapter.createBot(lhOwner, 'lh', { id: 'lh-lead', name: 'LH Lead Bot' })
    await adapter.createAutomation(lhOwner, 'lh', {
      id: 'lh-notion',
      name: 'LH Notion watcher',
      schedule: '*/30 * * * * *'
    })

    await adapter.createBot(qbOwner, 'qb', { id: 'qb-lead', name: 'Quibo Lead Bot' })
    await adapter.createAutomation(qbOwner, 'qb', {
      id: 'qb-sync',
      name: 'Quibo upstream sync',
      schedule: '0 */2 * * *'
    })

    const lhBots = (await adapter.listBots(lhOwner, 'lh')) as { id: string }[]
    const qbBots = (await adapter.listBots(qbOwner, 'qb')) as { id: string }[]
    expect(lhBots.map((b) => b.id)).toEqual(['lh-lead'])
    expect(qbBots.map((b) => b.id)).toEqual(['qb-lead'])

    const lhAutos = (await adapter.listAutomations(lhOwner, 'lh')) as { id: string }[]
    const qbAutos = (await adapter.listAutomations(qbOwner, 'qb')) as { id: string }[]
    expect(lhAutos.map((a) => a.id)).toEqual(['lh-notion'])
    expect(qbAutos.map((a) => a.id)).toEqual(['qb-sync'])

    // Cross-org access is blocked before touching orcad
    await expect(adapter.listBots(lhOwner, 'qb')).rejects.toMatchObject({
      code: 'FORBIDDEN_CROSS_ORG'
    })
    await expect(adapter.deleteBot(lhOwner, 'qb', 'qb-lead')).rejects.toMatchObject({
      code: 'FORBIDDEN_CROSS_ORG'
    })
    await expect(adapter.runAutomationNow(qbOwner, 'lh', 'lh-notion')).rejects.toMatchObject({
      code: 'FORBIDDEN_CROSS_ORG'
    })
  })
})

describe('orca-adapter least-privilege RBAC', () => {
  it('denies anonymous / unverified Slack callers on all operations', async () => {
    const { adapter, state } = makeHarness()
    const anon: OrcaCaller = { memberId: 'slack-u99', orgId: 'lh', role: 'anonymous', source: 'slack' }

    await expect(adapter.listBots(anon, 'lh')).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' })
    await expect(
      adapter.sendToBot(anon, 'lh', { botId: 'lh-lead', text: 'deploy prod' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' })
    expect(state.calls).toHaveLength(0)
  })

  it('restricts slack-member and viewer to read-only (replaces Orca full-access bot default)', async () => {
    const { adapter, state } = makeHarness()
    const owner: OrcaCaller = { memberId: 'omar', orgId: 'lh', role: 'owner', source: 'app' }
    const slackUser: OrcaCaller = {
      memberId: 'u-teammate',
      orgId: 'lh',
      role: 'slack-member',
      source: 'slack'
    }

    await adapter.createBot(owner, 'lh', { id: 'lh-lead', name: 'LH Lead Bot' })
    const listed = await adapter.listBots(slackUser, 'lh')
    expect(listed).toHaveLength(1)

    await expect(
      adapter.launchAgent(slackUser, 'lh', { worktreePath: '/wt/1', prompt: 'rm -rf' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' })
    await expect(
      adapter.createAutomation(slackUser, 'lh', { id: 'a1', name: 'x', schedule: '* * * * *' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' })
    expect(state.calls).toHaveLength(2) // only owner createBot + slackUser listBots
  })

  it('allows bot-worker to dispatch work inside its own org, but blocks destructive admin & human gates', async () => {
    const { adapter } = makeHarness()
    const owner: OrcaCaller = { memberId: 'omar', orgId: 'lh', role: 'owner', source: 'app' }
    const worker: OrcaCaller = {
      memberId: 'lh-lead',
      orgId: 'lh',
      role: 'bot-worker',
      source: 'bot'
    }

    await adapter.createBot(owner, 'lh', { id: 'lh-lead', name: 'LH Lead Bot' })
    await expect(
      adapter.sendToBot(worker, 'lh', { botId: 'lh-lead', text: 'status update' })
    ).resolves.toMatchObject({ delivered: true })

    await expect(adapter.deleteBot(worker, 'lh', 'lh-lead')).rejects.toMatchObject({
      code: 'FORBIDDEN_ROLE'
    })
    await expect(
      adapter.resolveHumanGate(worker, 'lh', {
        gateId: 'g1',
        kind: 'merge',
        decision: 'approve',
        signedApprovalId: 'fake'
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' })
  })

  it('requires a signed Postgres approval ID even for owner on human gates (spec, merge, deploy)', async () => {
    const { adapter, audit } = makeHarness()
    const owner: OrcaCaller = { memberId: 'omar', orgId: 'lh', role: 'owner', source: 'app' }

    await expect(
      adapter.resolveHumanGate(owner, 'lh', {
        gateId: 'g1',
        kind: 'merge',
        decision: 'approve'
      })
    ).rejects.toMatchObject({ code: 'SIGNED_APPROVAL_REQUIRED' })

    await expect(
      adapter.resolveHumanGate(owner, 'lh', {
        gateId: 'g1',
        kind: 'merge',
        decision: 'approve',
        signedApprovalId: 'pg-sig-2251'
      })
    ).resolves.toMatchObject({ ok: true, profileId: 'lh-prod' })

    expect(audit.some((e) => !e.allowed && e.operation === 'approve-gate')).toBe(true)
    expect(audit.some((e) => e.allowed && e.operation === 'approve-gate')).toBe(true)
  })
})
