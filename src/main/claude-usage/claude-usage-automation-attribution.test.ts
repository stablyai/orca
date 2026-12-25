import { expect, it } from 'vitest'
import { resolveAutomationRunUsage } from './claude-usage-automation-attribution'
import type { ClaudeUsagePersistedState, ClaudeUsageSession } from './types'

const SESSION_ID = 'b20f9a42-1d0d-4d2c-8f4a-6e4b8f9a1c31'
const FIRST_TURN_AT = Date.parse('2026-12-03T11:03:12.900Z')
const RUN_STARTED_AT = Date.parse('2026-12-03T11:05:07.300Z')
const RUN_COMPLETED_AT = Date.parse('2026-12-03T11:05:51.421Z')

function session(firstAt: number, lastAt: number): ClaudeUsageSession {
  return {
    sessionId: SESSION_ID,
    firstTimestamp: new Date(firstAt).toISOString(),
    lastTimestamp: new Date(lastAt).toISOString(),
    model: 'claude-sonnet-4-6',
    lastCwd: null,
    lastGitBranch: null,
    primaryWorktreeId: null,
    primaryRepoId: null,
    turnCount: 2,
    totalInputTokens: 1200,
    totalOutputTokens: 300,
    totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0,
    totalCacheWrite1hTokens: 0,
    locationBreakdown: []
  }
}

function state(
  sessions: ClaudeUsageSession[],
  scanFinishedAt: number | null
): ClaudeUsagePersistedState {
  return {
    schemaVersion: 7,
    worktreeFingerprint: '[]',
    processedFiles: [],
    sessions,
    dailyAggregates: [],
    scanState: {
      enabled: true,
      lastScanStartedAt: scanFinishedAt,
      lastScanCompletedAt: scanFinishedAt,
      lastScanError: null
    }
  }
}

function access(state0: ClaudeUsagePersistedState, onForcedRefresh?: () => void) {
  const current = state0
  let forced = 0
  return {
    access: {
      getState: () => current,
      refresh: async (force: boolean) => {
        if (force) {
          forced += 1
          onForcedRefresh?.()
        }
        return { lastScanError: null }
      },
      isScanning: () => false
    },
    forcedCount: () => forced
  }
}

it('concludes a stale-chat run without a forced rescan', async () => {
  // The chat's session already predates the run; no rescan can make it match.
  const stale = access(
    state([session(FIRST_TURN_AT, RUN_COMPLETED_AT - 10_000)], RUN_STARTED_AT - 60_000)
  )
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: 'folder:5f0c1c54-0d02-4c54-9c1b-2f6c7a8d9e01',
      terminalSessionId: null,
      providerSessionId: SESSION_ID,
      startedAt: RUN_STARTED_AT,
      completedAt: RUN_COMPLETED_AT
    },
    stale.access,
    { retryDelaysMs: [0, 0, 0], now: () => RUN_COMPLETED_AT + 500 }
  )

  expect(usage.status).toBe('unavailable')
  expect(usage.unavailableReason).toBe('no_matching_session')
  expect(stale.forcedCount()).toBe(0)
})

it('still scans and retries when the pinned session is not indexed yet', async () => {
  const sessions: ClaudeUsageSession[] = []
  const harness = access(state(sessions, null), () => {})
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: 'folder:5f0c1c54-0d02-4c54-9c1b-2f6c7a8d9e01',
      terminalSessionId: null,
      providerSessionId: SESSION_ID,
      startedAt: RUN_STARTED_AT,
      completedAt: RUN_COMPLETED_AT
    },
    harness.access,
    { retryDelaysMs: [0, 0, 0], now: () => RUN_COMPLETED_AT + 500 }
  )

  expect(usage.status).toBe('unavailable')
  expect(usage.unavailableReason).toBe('no_matching_session')
  expect(harness.forcedCount()).toBeGreaterThan(0)
})
