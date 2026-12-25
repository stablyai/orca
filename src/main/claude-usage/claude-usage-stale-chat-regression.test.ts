import { expect, it } from 'vitest'
import { resolveAutomationRunUsage } from './claude-usage-automation-attribution'
import type { ClaudeUsagePersistedState } from './types'

// The pruned attribution suite's fixture (#81904), inlined: a chat run whose Claude session's
// first turn predates a follow-up run in the same chat.
const CHAT_SESSION_ID = 'b20f9a42-1d0d-4d2c-8f4a-6e4b8f9a1c31'
const CHAT_WORKSPACE_ID = 'folder:5f0c1c54-0d02-4c54-9c1b-2f6c7a8d9e01'
const SESSION_FIRST_TURN_AT = Date.parse('2026-12-03T11:03:12.900Z')
const FOLLOW_UP_RUN_STARTED_AT = SESSION_FIRST_TURN_AT + 2 * 60_000
const RUN_COMPLETED_AT = Date.parse('2026-12-03T11:05:51.421Z')

function chatRunUsageState(): ClaudeUsagePersistedState {
  return {
    schemaVersion: 7,
    worktreeFingerprint: '[]',
    processedFiles: [],
    sessions: [
      {
        sessionId: CHAT_SESSION_ID,
        firstTimestamp: new Date(SESSION_FIRST_TURN_AT).toISOString(),
        lastTimestamp: '2026-12-03T11:05:40.000Z',
        model: 'claude-sonnet-4-6',
        lastCwd: '/home/me/.orca/bots/scout',
        lastGitBranch: null,
        primaryWorktreeId: '8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b::/home/me/.orca/bots/scout',
        primaryRepoId: '8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b',
        turnCount: 2,
        totalInputTokens: 1200,
        totalOutputTokens: 300,
        totalCacheReadTokens: 0,
        totalCacheWriteTokens: 0,
        totalCacheWrite1hTokens: 0,
        locationBreakdown: [
          {
            locationKey: 'worktree:8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b::/home/me/.orca/bots/scout',
            projectLabel: '.orca/bots/scout',
            repoId: '8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b',
            worktreeId: '8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b::/home/me/.orca/bots/scout',
            turnCount: 2,
            inputTokens: 1200,
            outputTokens: 300,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            cacheWrite1hTokens: 0
          }
        ]
      }
    ],
    dailyAggregates: [],
    scanState: {
      enabled: true,
      lastScanStartedAt: Date.parse('2026-12-03T11:05:51.423Z'),
      lastScanCompletedAt: Date.parse('2026-12-03T11:05:51.423Z'),
      lastScanError: null
    }
  }
}

it('skips the usage scan when the indexed chat session predates the run', async () => {
  let refreshes = 0
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: CHAT_WORKSPACE_ID,
      terminalSessionId: null,
      providerSessionId: CHAT_SESSION_ID,
      startedAt: FOLLOW_UP_RUN_STARTED_AT,
      completedAt: RUN_COMPLETED_AT
    },
    {
      getState: () => chatRunUsageState(),
      refresh: async () => {
        refreshes += 1
        return { lastScanError: null }
      },
      isScanning: () => false
    }
  )

  expect(usage.status).toBe('unavailable')
  expect(usage.unavailableReason).toBe('no_matching_session')
  expect(refreshes).toBe(0)
})

it('still scans when the run session is not yet in the index', async () => {
  let refreshes = 0
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: CHAT_WORKSPACE_ID,
      terminalSessionId: null,
      providerSessionId: CHAT_SESSION_ID,
      startedAt: FOLLOW_UP_RUN_STARTED_AT,
      completedAt: RUN_COMPLETED_AT
    },
    {
      getState: () => ({ ...chatRunUsageState(), sessions: [] }),
      refresh: async () => {
        refreshes += 1
        return { lastScanError: null }
      },
      isScanning: () => false
    }
  )

  expect(refreshes).toBeGreaterThan(0)
  expect(usage.status).toBe('unavailable')
  expect(usage.unavailableReason).toBe('no_matching_session')
})
