import { describe, expect, it, vi } from 'vitest'
import { createOrcaAdapter } from '../orca-adapter/adapter'
import { OrgAutomationEngine } from '../orca-adapter/org-automations'
import { bootstrapOrgProfiles } from '../orca-adapter/profile-bootstrap'
import type { OrcaCaller } from '../orca-adapter/types'
import {
  createLhReadOnlyNotionTrigger,
  DEFAULT_LH_NOTION_DATABASE_ID
} from './notion-trigger'

const lhCaller: OrcaCaller = {
  memberId: 'quibo-engine',
  orgId: 'learning-heroes',
  role: 'owner',
  source: 'engine'
}

describe('ReadOnlyNotionTrigger (LH Notion DB)', () => {
  it('stays safely disabled when NOTION_LH_TOKEN is missing', async () => {
    const fetchMock = vi.fn()
    const trigger = createLhReadOnlyNotionTrigger({
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    const summary = await trigger.pollOnce({ env: {} })
    expect(summary.enabled).toBe(false)
    expect(summary.disabledReason).toContain('NOTION_LH_TOKEN')
    expect(summary.emittedEvents).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('polls LH Notion DB read-only, deduplicates unchanged revisions, and dispatches org automations', async () => {
    const { registry } = await bootstrapOrgProfiles({
      getProfileCloudStatus: (profileId) => ({
        profileId,
        orcaCloudSignedIn: false,
        enabledConnectors: []
      })
    })

    const rpcCalls: { profileId: string; method: string; params: Record<string, unknown> }[] = []
    const adapter = createOrcaAdapter({
      registry,
      transport: {
        call: async <TResult = unknown>(req: {
          profileId: string
          method: string
          params: Record<string, unknown>
        }): Promise<TResult> => {
          rpcCalls.push(req)
          return { ok: true } as TResult
        }
      }
    })

    const engine = new OrgAutomationEngine({ adapter })
    engine.registerRule({
      id: 'lh-ready-ticket',
      orgId: 'learning-heroes',
      name: 'Notify LH Lead Bot on Ready Notion task',
      source: 'notion',
      eventType: 'task.updated',
      statusIn: ['Ready'],
      taskKind: 'ticket',
      action: { kind: 'send-to-bot', botId: 'lh-lead-bot', prefix: '[LH Notion]' },
      enabled: true
    })

    let requestedUrl = ''
    let requestedMethod = ''
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(input)
      requestedMethod = init?.method ?? 'GET'
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              id: 'page-abc',
              last_edited_time: '2026-12-22T00:00:00.000Z',
              url: 'https://www.notion.so/page-abc',
              properties: {
                Name: { type: 'title', title: [{ plain_text: 'ET-401 Add health endpoint' }] },
                Status: { type: 'status', status: { name: 'Ready' } },
                Labels: { type: 'multi_select', multi_select: [{ name: 'backend' }] }
              }
            }
          ]
        })
      } as unknown as Response
    })

    const trigger = createLhReadOnlyNotionTrigger({
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    const first = await trigger.pollOnce({
      env: { NOTION_LH_TOKEN: 'secret-test-token' },
      automationEngine: engine,
      caller: lhCaller
    })

    expect(requestedUrl).toContain(`/v1/databases/${DEFAULT_LH_NOTION_DATABASE_ID}/query`)
    expect(requestedMethod).toBe('POST')
    expect(first.enabled).toBe(true)
    expect(first.polledPages).toBe(1)
    expect(first.emittedEvents).toHaveLength(1)
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]?.profileId).toBe('lh-prod')

    // Second poll with identical last_edited_time emits nothing.
    const second = await trigger.pollOnce({
      env: { NOTION_LH_TOKEN: 'secret-test-token' },
      automationEngine: engine,
      caller: lhCaller
    })
    expect(second.emittedEvents).toHaveLength(0)
    expect(rpcCalls).toHaveLength(1)
  })
})
