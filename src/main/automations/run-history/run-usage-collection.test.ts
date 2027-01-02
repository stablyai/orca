import { afterEach, expect, it, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { readChatRecords } from '../../usage/agent-window/chat-records'
import { collectAutomationRunUsage } from './run-usage-collection'

vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  () => ({
    readAgentSessionRecordStore: vi.fn()
  })
)
vi.mock('../../usage/agent-window/chat-records', () => ({ readChatRecords: vi.fn() }))

const BOT_CLAUDE_SESSION_ID = 'b20f9a42-1d0d-4d2c-8f4a-6e4b8f9a1c31'
const BOT_FOLDER_WORKSPACE_ID = 'folder:5f0c1c54-0d02-4c54-9c1b-2f6c7a8d9e01'
const BOT_RUN_STARTED_AT = Date.parse('2026-12-03T11:03:07.300Z')
const BOT_RUN_COMPLETED_AT = Date.parse('2026-12-03T11:05:51.421Z')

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
  const collect = async (
    chatCreatedAt: number,
    overrides: Partial<Parameters<typeof collectAutomationRunUsage>[0]> = {}
  ) => {
    const view = agentSessionConversationView({
      ...agentSessionRecordFixture(),
      createdAt: chatCreatedAt
    })
    vi.mocked(readAgentSessionRecordStore).mockReturnValue({
      getRecord: () => view,
      listRecords: () => [view]
    })
    vi.mocked(readChatRecords).mockReturnValue({ getRecord: () => view })
    return collectAutomationRunUsage({
      automation: { ...AUTOMATION, reuseSession: true },
      run: CHAT_RUN,
      turnEndedAt: BOT_RUN_COMPLETED_AT,
      claudeUsage: { getAutomationRunUsage: async () => known },
      codexUsage: null,
      ...overrides
    })
  }
  const continued = async (chatCreatedAt: number) => (await collect(chatCreatedAt)).continuedSession
  // The automation sent this run into the chat its previous run used.
  expect(await continued(CHAT_RUN.createdAt - 1)).toBe(true)
  expect(await continued(CHAT_RUN.createdAt)).toBe(false)
  // A bot's run in an earlier chat is measured only by its own proven Claude turn.
  const automation = {
    ...AUTOMATION,
    bot: { botId: 'bot-1', resultsTo: 'chat' as const, runsIn: 'chat' as const }
  }
  const claudeChatTurn = {
    sessionId: BOT_CLAUDE_SESSION_ID,
    promptUuid: 'prompt',
    replyUuid: 'reply',
    startedAt: BOT_RUN_STARTED_AT,
    completedAt: BOT_RUN_COMPLETED_AT
  }
  const earlier = CHAT_RUN.createdAt - 1
  expect((await collect(earlier, { automation })).unavailableReason).toBe('ambiguous_session')
  expect(await collect(earlier, { automation, claudeChatTurn })).toMatchObject({
    status: 'known',
    continuedSession: true
  })
})
