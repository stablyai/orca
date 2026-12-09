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
