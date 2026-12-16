import { afterEach, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { resolveAutomationRunUsage } from '../../claude-usage/claude-usage-automation-attribution'
import {
  BOT_CLAUDE_SESSION_ID,
  BOT_FOLDER_WORKSPACE_ID,
  BOT_RUN_COMPLETED_AT,
  BOT_RUN_STARTED_AT,
  botRunClaudeUsageState,
  claudeUsageStateAccess
} from '../../claude-usage/claude-usage-automation-attribution.test-fixture'
import { resolveCodexAutomationRunUsage } from '../../codex-usage/codex-automation-run-attribution'
import {
  BOT_CODEX_THREAD_ID,
  botRunCodexUsageState,
  codexUsageStateAccess
} from '../../codex-usage/codex-automation-run-attribution.test-fixture'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { collectAutomationRunUsage } from './run-usage-collection'

vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  () => ({
    readAgentSessionRecordStore: vi.fn()
  })
)

afterEach(() => {
  vi.useRealTimers()
})

const AUTOMATION: Automation = {
  id: 'a-1',
  name: 'Scout',
  prompt: 'Look around',
  precheck: null,
  agentId: 'claude',
  runContext: null,
  projectId: 'repo-1',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'existing',
  workspaceId: BOT_FOLDER_WORKSPACE_ID,
  baseBranch: null,
  reuseSession: false,
  timezone: 'UTC',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: 1,
  enabled: true,
  nextRunAt: 2,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  createdAt: 1,
  updatedAt: 1
}

const CHAT_RUN: AutomationRun = {
  id: 'run-1',
  automationId: 'a-1',
  title: 'Scout #1',
  scheduledFor: 10,
  status: 'completed',
  trigger: 'scheduled',
  workspaceId: BOT_FOLDER_WORKSPACE_ID,
  sessionKind: 'chat',
  chatSessionId: 'session-alpha-1',
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: null,
  startedAt: BOT_RUN_STARTED_AT,
  dispatchedAt: BOT_RUN_STARTED_AT,
  createdAt: 10
}

it("matches a chat run's Claude usage by the head of its record's provider handle chain", async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: BOT_RUN_COMPLETED_AT })
  const record = agentSessionRecordFixture()
  const view = agentSessionConversationView({
    ...record,
    providerHandleChain: [
      ...record.providerHandleChain,
      {
        linkId: 'link-2',
        origin: 'resumed',
        mintedAtFence: record.lease.runtimeFence,
        observedAt: 2_000,
        handle: claudeProviderHandle(BOT_CLAUDE_SESSION_ID, null)
      }
    ]
  })
  vi.mocked(readAgentSessionRecordStore).mockReturnValue({
    getRecord: (sessionId) => (sessionId === view.sessionId ? view : null),
    listRecords: () => [view]
  })
  const state = botRunClaudeUsageState()

  const usage = await collectAutomationRunUsage({
    automation: AUTOMATION,
    run: CHAT_RUN,
    claudeUsage: {
      getAutomationRunUsage: (input) =>
        resolveAutomationRunUsage(input, claudeUsageStateAccess(state))
    },
    codexUsage: null
  })

  expect(usage).toMatchObject({
    status: 'known',
    providerSessionId: BOT_CLAUDE_SESSION_ID,
    totalTokens: 1500
  })
})

it.each(['codex', 'claude'] as const)(
  "matches a folder chat run's Codex usage by its record's thread id when the automation's agent is %s",
  async (agentId) => {
    vi.useFakeTimers({ toFake: ['Date'], now: BOT_RUN_COMPLETED_AT })
    const record = agentSessionRecordFixture()
    const view = agentSessionConversationView({
      ...record,
      provider: 'codex',
      providerHandleChain: [
        { ...record.providerHandleChain[0], handle: codexProviderHandle(BOT_CODEX_THREAD_ID) }
      ]
    })
    vi.mocked(readAgentSessionRecordStore).mockReturnValue({
      getRecord: (sessionId) => (sessionId === view.sessionId ? view : null),
      listRecords: () => [view]
    })
    const state = botRunCodexUsageState()

    const usage = await collectAutomationRunUsage({
      automation: { ...AUTOMATION, agentId },
      run: CHAT_RUN,
      claudeUsage: null,
      codexUsage: {
        getAutomationRunUsage: (input) =>
          resolveCodexAutomationRunUsage(input, codexUsageStateAccess(state))
      }
    })

    expect(usage).toMatchObject({
      status: 'known',
      provider: 'codex',
      providerSessionId: BOT_CODEX_THREAD_ID,
      totalTokens: 1250
    })
  }
)

it('keeps a chat run launched on an agent without usage unsupported after a switch to Codex', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: BOT_RUN_COMPLETED_AT })
  const view = agentSessionConversationView({
    ...agentSessionRecordFixture(),
    provider: 'gemini'
  })
  vi.mocked(readAgentSessionRecordStore).mockReturnValue({
    getRecord: (sessionId) => (sessionId === view.sessionId ? view : null),
    listRecords: () => [view]
  })
  const state = botRunCodexUsageState()

  const usage = await collectAutomationRunUsage({
    automation: { ...AUTOMATION, agentId: 'codex' },
    run: CHAT_RUN,
    claudeUsage: null,
    codexUsage: {
      getAutomationRunUsage: (input) =>
        resolveCodexAutomationRunUsage(input, codexUsageStateAccess(state))
    }
  })

  expect(usage).toMatchObject({ provider: null, unavailableReason: 'provider_unsupported' })
})

it('marks a measured run in a reused chat as continuing its session, and one in a fresh chat as not', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: BOT_RUN_COMPLETED_AT })
  const known = {
    status: 'known' as const,
    provider: 'claude' as const,
    model: null,
    inputTokens: 100,
    outputTokens: 10,
    cacheReadTokens: 50_000,
    cacheWriteTokens: 0,
    reasoningOutputTokens: null,
    totalTokens: 50_110,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: BOT_CLAUDE_SESSION_ID,
    attribution: 'provider_session_time_window' as const,
    collectedAt: BOT_RUN_COMPLETED_AT,
    unavailableReason: null,
    unavailableMessage: null
  }
  const continued = async (chatCreatedAt: number) => {
    const view = agentSessionConversationView({
      ...agentSessionRecordFixture(),
      createdAt: chatCreatedAt
    })
    vi.mocked(readAgentSessionRecordStore).mockReturnValue({
      getRecord: () => view,
      listRecords: () => [view]
    })
    const usage = await collectAutomationRunUsage({
      automation: { ...AUTOMATION, reuseSession: true },
      run: CHAT_RUN,
      claudeUsage: { getAutomationRunUsage: async () => known },
      codexUsage: null
    })
    return usage.continuedSession
  }
  // The automation sent this run into the chat its previous run used.
  expect(await continued(CHAT_RUN.createdAt - 1)).toBe(true)
  expect(await continued(CHAT_RUN.createdAt)).toBe(false)
})
