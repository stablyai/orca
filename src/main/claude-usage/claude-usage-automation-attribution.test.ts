import { expect, it } from 'vitest'
import { resolveAutomationRunUsage } from './claude-usage-automation-attribution'
import {
  BOT_CLAUDE_SESSION_ID,
  BOT_FOLDER_WORKSPACE_ID,
  BOT_RUN_COMPLETED_AT,
  BOT_RUN_STARTED_AT,
  BOT_SESSION_FIRST_TURN_AT,
  botRunClaudeUsageState,
  claudeUsageStateAccess
} from './claude-usage-automation-attribution.test-fixture'
import { buildBreakdown } from './claude-usage-report-aggregation'
import { aggregateClaudeUsage } from './usage-aggregation'

it("matches a new-chat bot run by the chat's Claude session id", async () => {
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: BOT_FOLDER_WORKSPACE_ID,
      terminalSessionId: null,
      providerSessionId: BOT_CLAUDE_SESSION_ID,
      startedAt: BOT_RUN_STARTED_AT,
      completedAt: BOT_RUN_COMPLETED_AT
    },
    claudeUsageStateAccess(botRunClaudeUsageState())
  )

  expect(usage.status).toBe('known')
  expect(usage.providerSessionId).toBe(BOT_CLAUDE_SESSION_ID)
  expect(usage.totalTokens).toBe(1500)
})

it('reports no match for a follow-up run in a chat whose session started before the run', async () => {
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: BOT_FOLDER_WORKSPACE_ID,
      terminalSessionId: null,
      providerSessionId: BOT_CLAUDE_SESSION_ID,
      startedAt: BOT_SESSION_FIRST_TURN_AT + 2 * 60_000,
      completedAt: BOT_RUN_COMPLETED_AT
    },
    claudeUsageStateAccess(botRunClaudeUsageState())
  )

  expect(usage.status).toBe('unavailable')
  expect(usage.unavailableReason).toBe('no_matching_session')
})

it('retries recently completed runs when Claude writes its session log after completion', async () => {
  const populated = botRunClaudeUsageState()
  const empty: ReturnType<typeof botRunClaudeUsageState> = { ...populated, sessions: [] }
  let state = empty
  let forceRefreshes = 0
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: BOT_FOLDER_WORKSPACE_ID,
      terminalSessionId: null,
      providerSessionId: BOT_CLAUDE_SESSION_ID,
      startedAt: BOT_RUN_STARTED_AT,
      completedAt: BOT_RUN_COMPLETED_AT
    },
    {
      getState: () => state,
      refresh: async (force) => {
        if (force) {
          forceRefreshes += 1
        }
        if (forceRefreshes >= 2) {
          state = populated
        }
        return { lastScanError: null }
      },
      isScanning: () => false
    },
    { retryDelaysMs: [0, 0, 0], now: () => BOT_RUN_COMPLETED_AT + 500 }
  )

  expect(usage.status).toBe('known')
  expect(usage.providerSessionId).toBe(BOT_CLAUDE_SESSION_ID)
  expect(forceRefreshes).toBe(2)
})

it('stops retrying immediately when aborted', async () => {
  const empty = { ...botRunClaudeUsageState(), sessions: [] }
  const controller = new AbortController()
  controller.abort()
  let refreshes = 0
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: BOT_FOLDER_WORKSPACE_ID,
      terminalSessionId: null,
      providerSessionId: BOT_CLAUDE_SESSION_ID,
      startedAt: BOT_RUN_STARTED_AT,
      completedAt: BOT_RUN_COMPLETED_AT
    },
    {
      getState: () => empty,
      refresh: async () => {
        refreshes += 1
        return { lastScanError: null }
      },
      isScanning: () => false
    },
    { retryDelaysMs: [10_000], signal: controller.signal, now: () => BOT_RUN_COMPLETED_AT + 500 }
  )

  expect(usage.status).toBe('unavailable')
  expect(usage.unavailableReason).toBe('no_matching_session')
  expect(refreshes).toBe(1)
})

function usageOfTurns(models: string[]) {
  return aggregateClaudeUsage(
    models.map((model) => ({
      sessionId: BOT_CLAUDE_SESSION_ID,
      timestamp: new Date(BOT_SESSION_FIRST_TURN_AT).toISOString(),
      day: '2026-12-03',
      model,
      cwd: null,
      gitBranch: null,
      projectKey: 'scout',
      projectLabel: 'scout',
      repoId: null,
      worktreeId: null,
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheWrite1hTokens: 0
    }))
  )
}

it.each([
  ['standard turn first', ['claude-opus-5-5', 'claude-opus-5-6', 'claude-opus-5-5 (fast)'], 12],
  ['Fast turn first', ['claude-opus-5-5 (fast)', 'claude-opus-5-6', 'claude-opus-5-5'], 12],
  ['only Fast turns', ['claude-opus-5-6 (fast)', 'claude-opus-5-5 (fast)'], 16]
])('charges a run the Fast rate only if every turn was Fast: %s', async (_, models, costUsd) => {
  const { sessions } = usageOfTurns(models)
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: BOT_FOLDER_WORKSPACE_ID,
      terminalSessionId: null,
      providerSessionId: BOT_CLAUDE_SESSION_ID,
      startedAt: BOT_RUN_STARTED_AT,
      completedAt: BOT_RUN_COMPLETED_AT
    },
    claudeUsageStateAccess({ ...botRunClaudeUsageState(), sessions })
  )

  expect(usage.model).toBe('claude-opus-5-5')
  expect(usage.estimatedCostUsd).toBeCloseTo(costUsd, 10)
})

it('adds Fast and standard turns of a model up in one row, each at its own rate', () => {
  const state = {
    ...botRunClaudeUsageState(),
    ...usageOfTurns(['claude-opus-5-5', 'claude-opus-5-5 (fast)'])
  }

  expect(buildBreakdown(state, 'all', 'all', 'model')).toMatchObject([
    { label: 'claude-opus-5-5', turns: 2, sessions: 1, estimatedCostUsd: 12 }
  ])
})
