import { describe, expect, it, vi } from 'vitest'
import { createOrcaAdapter } from './adapter'
import { OrgProfileRegistry } from './profile-registry'
import {
  createConfiguredOrgRuntime,
  LH_PROD_WATCH_ONLY_CONFIG,
  QB_PERSONAL_RUNTIME_CONFIG
} from './runtime-profiles'
import { ORCA_RPC_METHODS, OrcaAdapterError, type OrcaCaller } from './types'

const qbCaller: OrcaCaller = {
  memberId: 'omar',
  orgId: 'quibo-personal',
  role: 'owner',
  source: 'engine'
}

const lhCaller: OrcaCaller = {
  memberId: 'omar',
  orgId: 'learning-heroes',
  role: 'owner',
  source: 'engine'
}

describe('runtime-profiles: qb-personal active & lh-prod watch-only', () => {
  it('activates qb-personal against :7741, enforces zero-Orca-Cloud, and dispatches live bot/quota calls', async () => {
    const registry = new OrgProfileRegistry([QB_PERSONAL_RUNTIME_CONFIG.profile])
    const rpcCalls: string[] = []
    const adapter = createOrcaAdapter({
      registry,
      transport: {
        call: async <TResult = unknown>(req: {
          profileId: string
          method: string
          params: Record<string, unknown>
        }): Promise<TResult> => {
          rpcCalls.push(`${req.profileId}:${req.method}`)
          if (req.method === ORCA_RPC_METHODS.accountsList) {
            return [{ accountId: 'qb-claude-1', active: true, weeklyUsedPct: 35 }] as TResult
          }
          return { ok: true } as TResult
        }
      }
    })

    const runtime = await createConfiguredOrgRuntime({
      config: QB_PERSONAL_RUNTIME_CONFIG,
      adapter,
      getProfileCloudStatus: (profileId) => ({
        profileId,
        orcaCloudSignedIn: false,
        enabledConnectors: []
      }),
      initialRules: [
        {
          id: 'qb-daily-digest',
          orgId: 'quibo-personal',
          name: 'Personal bot digest',
          source: 'schedule',
          eventType: 'cron.daily',
          taskKind: 'ticket',
          action: { kind: 'send-to-bot', botId: 'qb-bot' },
          enabled: true
        }
      ]
    })

    const quota = await runtime.quotaManager.evaluate(qbCaller, 'quibo-personal', 'ticket')
    expect(quota.allowed).toBe(true)
    expect(quota.weeklyUsedPct).toBe(35)

    const dispatched = await runtime.automationEngine.dispatch(qbCaller, {
      orgId: 'quibo-personal',
      source: 'schedule',
      eventType: 'cron.daily',
      dedupeKey: '2026-12-22',
      summary: 'Daily summary'
    })
    expect(dispatched[0]?.status).toBe('dispatched')
    expect(rpcCalls).toContain(`qb-personal:${ORCA_RPC_METHODS.botsSend}`)
  })

  it('forces lh-prod watch-only automations into dry-run and never dispatches live bot/agent RPCs', async () => {
    const registry = new OrgProfileRegistry([LH_PROD_WATCH_ONLY_CONFIG.profile])
    const transportCall = vi.fn(async ({ method }: { method: string }) => {
      if (method === ORCA_RPC_METHODS.accountsList) {
        return [{ accountId: 'lh-claude-1', active: true, weeklyUsedPct: 42 }]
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

    const runtime = await createConfiguredOrgRuntime({
      config: LH_PROD_WATCH_ONLY_CONFIG,
      adapter,
      getProfileCloudStatus: (profileId) => ({
        profileId,
        orcaCloudSignedIn: false,
        enabledConnectors: []
      }),
      initialRules: [
        {
          id: 'lh-notion-watch',
          orgId: 'learning-heroes',
          name: 'Watch LH Notion DB',
          source: 'notion',
          eventType: 'task.updated',
          statusIn: ['Not started', 'In progress'],
          taskKind: 'ticket',
          action: { kind: 'send-to-bot', botId: 'lh-lead-bot' },
          enabled: true,
          dryRun: false
        }
      ]
    })

    const result = await runtime.automationEngine.dispatch(lhCaller, {
      orgId: 'learning-heroes',
      source: 'notion',
      eventType: 'task.updated',
      dedupeKey: 'page-43dbd3bd:v1',
      status: 'Not started',
      summary: 'Watch-only LH task'
    })
    expect(result).toEqual([
      {
        ruleId: 'lh-notion-watch',
        orgId: 'learning-heroes',
        status: 'dry-run',
        reason: 'Rule configured in dry-run mode'
      }
    ])
    expect(transportCall).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: ORCA_RPC_METHODS.botsSend })
    )
  })

  it('refuses bootstrap if profile is signed into Orca Cloud', async () => {
    const registry = new OrgProfileRegistry([LH_PROD_WATCH_ONLY_CONFIG.profile])
    const adapter = createOrcaAdapter({
      registry,
      transport: {
        call: async <TResult = unknown>(): Promise<TResult> => ({ ok: true }) as TResult
      }
    })

    await expect(
      createConfiguredOrgRuntime({
        config: LH_PROD_WATCH_ONLY_CONFIG,
        adapter,
        getProfileCloudStatus: (profileId) => ({
          profileId,
          orcaCloudSignedIn: true,
          enabledConnectors: []
        })
      })
    ).rejects.toThrowError(OrcaAdapterError)
  })
})
