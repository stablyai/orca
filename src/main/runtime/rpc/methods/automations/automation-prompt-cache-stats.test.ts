import { describe, expect, it, vi } from 'vitest'
import { summarizePromptCache } from '#shared/agent-usage/prompt-cache/prompt-cache-stats'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import type { RpcContext } from '../../core'
import { AUTOMATION_PROMPT_CACHE_STATS_METHOD } from './automation-prompt-cache-stats'

const unavailable: AutomationRunUsage = {
  status: 'unavailable',
  provider: null,
  model: null,
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  reasoningOutputTokens: null,
  totalTokens: null,
  estimatedCostUsd: null,
  estimatedCostSource: null,
  providerSessionId: null,
  attribution: null,
  collectedAt: 1,
  unavailableReason: 'scan_failed',
  unavailableMessage: null
}

vi.mock('./worker-usage-read', () => ({
  recordAndReadWorkerUsage: async () => ({
    recorded: [{ agent: 'grok', resumed: false, usage: unavailable }],
    pending: false
  })
}))

const turnSummary = summarizePromptCache([{ resumed: true, tokens: null }])

vi.mock('../../../orchestration/db/reader-worker/orchestration-reader-client', () => ({
  orchestrationReader: () => ({
    read: async () => ({
      byBot: [{ botId: 'bot-2', summary: turnSummary }],
      byProvider: [{ provider: 'claude', summary: turnSummary }]
    })
  })
}))

vi.mock('../../../../bots/turns/bot-turn-usage-recorder', () => ({
  botTurnUsageRecording: () => false
}))

const run = (id: string, automationId: string) => ({
  id,
  automationId,
  status: 'completed',
  createdAt: 1,
  startedAt: 1,
  usage: unavailable
})

describe('automation prompt cache stats', () => {
  // Automations and bot runs come from the automation history, bot chat turns from the turn
  // ledger, workers from Dispatch usage.
  it('reports automations, bot runs, bot chat turns and workers in one breakdown', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these.
    const runtime = {
      parts: {
        commands: {
          automations: {
            list: () => [
              { id: 'auto-1', name: 'Nightly', agentId: 'claude', bot: null },
              { id: 'auto-2', name: 'Bot task', agentId: 'antigravity', bot: { botId: 'bot-1' } }
            ],
            listRuns: () => [run('run-1', 'auto-1'), run('run-2', 'auto-2')]
          }
        },
        bots: {
          records: {
            list: () => [
              { id: 'bot-1', name: 'Helper' },
              { id: 'bot-2', name: 'Chatter' }
            ]
          }
        },
        orchestration: { getOrchestrationDb: () => null }
      }
    } as unknown as RpcContext['runtime']

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these.
    const result = await AUTOMATION_PROMPT_CACHE_STATS_METHOD.handler(undefined, {
      runtime
    } as RpcContext)

    expect(result.rows.map(({ source, agent }) => `${source}:${agent}`).sort()).toEqual([
      'automations:claude',
      'bots:antigravity',
      'bots:claude',
      'workers:grok'
    ])
    expect(result.items.map(({ kind, label }) => `${kind}:${label}`).sort()).toEqual([
      'automation:Nightly',
      'bot:Chatter',
      'bot:Helper',
      'workers:grok'
    ])
    expect(result.pending).toBe(false)
  })
})
