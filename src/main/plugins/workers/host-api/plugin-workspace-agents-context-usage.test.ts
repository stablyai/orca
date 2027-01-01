import { describe, expect, it } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import {
  summarizeAgentContextUsage,
  type AgentContextUsageSummary
} from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import { getBoundPluginHostMethod, type PluginHostServices } from './plugin-host-method-bindings'
import type { PluginAgentStatusRow } from './plugin-workspace-projection'

const WORKTREE_ID = 'wt-feishu-bridge'
const CHAT_SESSION_ID = 'cee7c4e7-1111-4222-8333-444444444444'

function createServices(
  rows: readonly PluginAgentStatusRow[],
  overrides: Partial<PluginHostServices> = {}
): PluginHostServices {
  return {
    resolveActiveWorktreeContext: async () => ({
      worktreeId: WORKTREE_ID,
      branch: 'main',
      displayName: 'orca'
    }),
    listWorktreeTerminals: async () => [
      { id: 'term-1', title: 'Claude terminal', paneKey: 'tab-1:leaf-1' }
    ],
    listAgentStatuses: () => rows,
    sendTerminalText: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false }),
    storage: {
      get: () => undefined,
      set: () => ({ ok: true }),
      delete: () => {},
      keys: () => []
    },
    secrets: {
      get: () => ({ ok: true, value: null }),
      set: () => ({ ok: true }),
      delete: () => {},
      protection: () => 'unavailable'
    },
    settings: { getAll: () => ({}), set: () => ({ ok: true }) },
    ...overrides
  }
}

async function callAgentsList(services: PluginHostServices) {
  const bound = getBoundPluginHostMethod('agents.list')
  if (!bound) {
    throw new Error('agents.list binding missing')
  }
  const prepared = bound.prepare(undefined)
  if (!prepared.ok) {
    throw new Error(`prepare failed: ${prepared.issue}`)
  }
  const ctx: PluginHostMethodContext = {
    pluginId: 'test.feishu-bridge',
    surface: 'worker',
    services,
    scope: UNSCOPED_PLUGIN_HOST_CALL
  }
  const outcome = await prepared.execute(ctx)
  if (!outcome) {
    throw new Error('agents.list returned null outcome')
  }
  return outcome.value
}

describe('summarizeAgentContextUsage', () => {
  it('maps reported token usage with composer-equivalent rounding', () => {
    expect(
      summarizeAgentContextUsage({
        window: { tokens: 1_000_000, capturedAt: 1798598876963 },
        used: {
          kind: 'report',
          model: 'devpilot-max/deepseek-v4-1-flash',
          usedTokens: 262_900,
          windowTokens: 1_000_000,
          percentage: 26.29,
          categories: [],
          capturedAt: 1798598876963
        }
      })
    ).toEqual({
      usedTokens: 262_900,
      capacityTokens: 1_000_000,
      percentage: 26.3,
      basis: 'reported',
      capturedAt: 1798598876963
    })
  })

  it('keeps token fields null for percentage-only providers like Kiro', () => {
    expect(
      summarizeAgentContextUsage({
        used: { kind: 'percentage', percentage: 42, capturedAt: 1798598877000 }
      })
    ).toEqual({
      usedTokens: null,
      capacityTokens: null,
      percentage: 42,
      basis: 'percentage-only',
      capturedAt: 1798598877000
    })
  })

  it('marks token estimates as estimated and never invents a missing capacity', () => {
    expect(
      summarizeAgentContextUsage({
        window: { tokens: 200_000, capturedAt: 1000 },
        used: {
          kind: 'estimate',
          usage: {
            inputTokens: 40_000,
            cacheCreationInputTokens: 5_000,
            cacheReadInputTokens: 5_000,
            outputTokens: 2_000
          },
          capturedAt: 2000
        }
      })
    ).toEqual({
      usedTokens: 50_000,
      capacityTokens: 200_000,
      percentage: 25,
      basis: 'estimated',
      capturedAt: 2000
    })

    expect(
      summarizeAgentContextUsage({
        used: {
          kind: 'estimate',
          usage: {
            inputTokens: 12_000,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 500
          },
          capturedAt: 3000
        }
      })
    ).toEqual({
      usedTokens: 12_000,
      capacityTokens: null,
      percentage: null,
      basis: 'estimated',
      capturedAt: 3000
    })
  })

  it('returns basis unknown after compaction and null when never reported', () => {
    expect(summarizeAgentContextUsage(null)).toBeNull()
    expect(summarizeAgentContextUsage({})).toBeNull()
    expect(summarizeAgentContextUsage({ window: { tokens: 200_000, capturedAt: 1000 } })).toBeNull()

    expect(
      summarizeAgentContextUsage({
        window: { tokens: 272_000, capturedAt: 4000 },
        used: { kind: 'unknown', capturedAt: 4000 }
      })
    ).toEqual({
      usedTokens: null,
      capacityTokens: 272_000,
      percentage: null,
      basis: 'unknown',
      capturedAt: 4000
    })
  })
})

describe('agents.list session metadata and context usage', () => {
  it('exposes effective modelId, reasoningEffort, and reported contextUsage for chats', async () => {
    const reportedUsage: AgentContextUsageSummary = {
      usedTokens: 262_900,
      capacityTokens: 1_000_000,
      percentage: 26.3,
      basis: 'reported',
      capturedAt: 1798598876963
    }
    const services = createServices(
      [
        {
          paneKey: chatPaneKey(CHAT_SESSION_ID),
          worktreeId: WORKTREE_ID,
          state: 'done',
          agentType: 'pi',
          stateStartedAt: 1798598876000
        }
      ],
      {
        readChatSessionInfo: (sessionId) =>
          sessionId === CHAT_SESSION_ID
            ? {
                modelId: 'devpilot-max/deepseek-v4-1-flash',
                reasoningEffort: 'max',
                contextUsage: reportedUsage
              }
            : null
      }
    )

    const result = await callAgentsList(services)
    expect(result).toEqual({
      agents: [
        {
          terminalId: null,
          title: null,
          agent: 'pi',
          state: 'done',
          stateStartedAt: 1798598876000,
          sessionId: null,
          task: null,
          modelId: 'devpilot-max/deepseek-v4-1-flash',
          reasoningEffort: 'max',
          contextUsage: reportedUsage
        }
      ]
    })
  })

  it('exposes percentage-only usage and null fields when unknown without ever returning 0', async () => {
    const kiroChatId = 'kiro-chat-1'
    const freshChatId = 'fresh-chat-2'
    const services = createServices(
      [
        {
          paneKey: chatPaneKey(kiroChatId),
          worktreeId: WORKTREE_ID,
          state: 'working',
          agentType: 'kiro',
          stateStartedAt: 3000
        },
        {
          paneKey: chatPaneKey(freshChatId),
          worktreeId: WORKTREE_ID,
          state: 'done',
          agentType: 'claude',
          stateStartedAt: 2000,
          model: 'default'
        },
        {
          paneKey: 'tab-1:leaf-1',
          worktreeId: WORKTREE_ID,
          terminalHandle: 'term-1',
          state: 'waiting',
          agentType: 'claude',
          stateStartedAt: 1000,
          model: 'claude-sonnet-4-6'
        }
      ],
      {
        readChatSessionInfo: (sessionId) => {
          if (sessionId === kiroChatId) {
            return {
              modelId: 'kiro-default',
              reasoningEffort: null,
              contextUsage: {
                usedTokens: null,
                capacityTokens: null,
                percentage: 37,
                basis: 'percentage-only',
                capturedAt: 3100
              }
            }
          }
          return null
        }
      }
    )

    const result = await callAgentsList(services)
    expect(result).toEqual({
      agents: [
        {
          terminalId: null,
          title: null,
          agent: 'kiro',
          state: 'working',
          stateStartedAt: 3000,
          sessionId: null,
          task: null,
          modelId: 'kiro-default',
          reasoningEffort: null,
          contextUsage: {
            usedTokens: null,
            capacityTokens: null,
            percentage: 37,
            basis: 'percentage-only',
            capturedAt: 3100
          }
        },
        {
          terminalId: null,
          title: null,
          agent: 'claude',
          state: 'done',
          stateStartedAt: 2000,
          sessionId: null,
          task: null,
          modelId: null,
          reasoningEffort: null,
          contextUsage: null
        },
        {
          terminalId: 'term-1',
          title: 'Claude terminal',
          agent: 'claude',
          state: 'waiting',
          stateStartedAt: 1000,
          sessionId: null,
          task: null,
          modelId: 'claude-sonnet-4-6',
          reasoningEffort: null,
          contextUsage: null
        }
      ]
    })
  })
})
